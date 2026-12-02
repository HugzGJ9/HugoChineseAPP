// Copies Source Han Serif CN (思源宋体, SIL OFL-1.1, variable weight 250–900, pre-split into unicode-range woff2 chunks by
// @chinese-fonts/syst) into public/song so the app serves it from its own origin. It is the one hanzi font of the app
// (decisions UI-5): the browser fetches only the chunks of the characters on screen; the service worker caches them at
// runtime and never precaches them.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const src = 'node_modules/@chinese-fonts/syst/dist/SourceHanSerifCN';
const dest = 'public/song';
if (!existsSync(src)) {
  console.warn('@chinese-fonts/syst not installed; the hanzi font will fall back to system fonts');
  process.exit(0);
}
if (existsSync(join(dest, 'song.css'))) process.exit(0);
mkdirSync(dest, { recursive: true });
let n = 0;
for (const f of readdirSync(src)) {
  if (!f.endsWith('.woff2')) continue;
  cpSync(join(src, f), join(dest, f));
  n++;
}
// CJK only: every range below U+2E80 (Latin, pinyin letters, symbols) is cut, and the family is renamed 'Hugo Song', so
// the font can lead --font and --hanzi in styles.css: every hanzi in the app (lists, menus, tabs, Grammar sentences)
// draws in 宋体 while Latin text keeps the system font.
const out = [];
for (const block of readFileSync(join(src, 'result.css'), 'utf8').match(/@font-face\s*{[^}]*}/g) ?? []) {
  const m = block.match(/unicode-range:([^;}]*)/);
  if (!m) continue;
  const keep = m[1].split(',').map((r) => r.trim()).filter((r) => {
    const [a, b = a] = r.replace(/^U\+/i, '').split('-');
    return parseInt(b, 16) >= 0x2e80;
  }).map((r) => {
    const [a, b] = r.replace(/^U\+/i, '').split('-');
    return b && parseInt(a, 16) < 0x2e80 ? `U+2E80-${b}` : r;
  });
  if (!keep.length) continue;
  out.push(block.replace(m[0], `unicode-range:${keep.join(',')}`).replace(/font-family:[^;}]*/, 'font-family:"Hugo Song"'));
}
writeFileSync(join(dest, 'song.css'), out.join('\n') + '\n');
writeFileSync(
  join(dest, 'OFL.txt'),
  'Source Han Serif. Copyright 2017-2022 Adobe (http://www.adobe.com/), with Reserved Font Name \'Source\'.\n' +
    'This Font Software is licensed under the SIL Open Font License, Version 1.1: https://openfontlicense.org\n',
);
console.log(`copied ${n} font chunks to ${dest}`);
