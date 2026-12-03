// Copies Noto Sans SC (= Source Han Sans SC, 思源黑体, SIL OFL-1.1, variable weight 100–900, pre-split into unicode-range
// woff2 chunks by @fontsource-variable/noto-sans-sc) into public/hanzi so the app serves it from its own origin. It is the
// one hanzi font of the app (decisions UI-6): the browser fetches only the chunks of the characters on screen; the service
// worker caches them at runtime (cache 'hanzi-font') and never precaches them, only hanzi.css.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const src = 'node_modules/@fontsource-variable/noto-sans-sc';
const dest = 'public/hanzi';
rmSync('public/song', { recursive: true, force: true }); // the old serif font
if (!existsSync(src)) {
  console.warn('@fontsource-variable/noto-sans-sc not installed; the hanzi font will fall back to system fonts');
  process.exit(0);
}
if (existsSync(join(dest, 'hanzi.css'))) process.exit(0);
mkdirSync(dest, { recursive: true });
// CJK only: the named chunks (latin, latin-ext, cyrillic, vietnamese) are dropped, and in the numbered ones every range
// below U+2E80 (Latin, pinyin letters, symbols) is cut. The family is renamed 'Hugo Sans', so it can lead --font and
// --hanzi in styles.css: every hanzi in the app draws in sans while Latin text keeps the system font.
const out = [];
let n = 0;
for (const block of readFileSync(join(src, 'index.css'), 'utf8').match(/@font-face\s*{[^}]*}/g) ?? []) {
  const m = block.match(/unicode-range:([^;}]*)/);
  const file = block.match(/url\(\.\/files\/([^)]+)\)/);
  if (!m || !file || !/noto-sans-sc-\d+-wght/.test(file[1])) continue;
  const keep = m[1].split(',').map((r) => r.trim()).filter((r) => {
    const [a, b = a] = r.replace(/^U\+/i, '').split('-');
    return parseInt(b, 16) >= 0x2e80;
  }).map((r) => {
    const [a, b] = r.replace(/^U\+/i, '').split('-');
    return b && parseInt(a, 16) < 0x2e80 ? `U+2E80-${b}` : r;
  });
  if (!keep.length) continue;
  cpSync(join(src, 'files', file[1]), join(dest, file[1]));
  n++;
  out.push(
    block
      .replace(m[0], `unicode-range:${keep.join(',')}`)
      .replace(/font-family:[^;}]*/, "font-family:'Hugo Sans'")
      .replace(`url(./files/${file[1]})`, `url(${file[1]})`)
      .replace("format('woff2-variations')", "format('woff2')"),
  );
}
writeFileSync(join(dest, 'hanzi.css'), out.join('\n') + '\n');
cpSync(join(src, 'LICENSE'), join(dest, 'OFL.txt'));
console.log(`copied ${n} font chunks to ${dest}`);
