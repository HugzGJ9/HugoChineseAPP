// Imported by scripts/ (Node strips the types): no imports, erasable types only.
// Short dictionary definitions for the word panel (Hugo, 2026-11-29: "short, clear, straight to the point"). Pure.
// CC-CEDICT / CFDICT senses carry notes, "e.g." lists, pinyin and usage hints. shortDef keeps a few core meanings:
// each sense is cleaned then split on ';', long or noisy brackets are dropped, pointer senses (see / variant of / surname) skipped,
// short meanings preferred, duplicates removed. The full entry stays available behind "Full entry".

const HAN = /\p{Script=Han}/u;
const NOISY = /\b(e\.g\.|as in|etc|i\.e\.|lit\.|fig\.|abbr\.|cf\.|used in|ex\.|p\.ex\.|par ex)/i;
const POINTER = /^(?:(?:old |archaic |erhua |japanese |taiwan )?variant of|see\b|surname\b|voir\b|variante\b|nom de famille\b|Kangxi radical\b|CL:|classificateur:)/i;

/** One meaning without its noisy brackets: "status (social, legal etc)" → "status"; "to start (a task)" stays. */
export function cleanPart(part: string): string {
  let s = part.replace(/\s*"[^"]*"/g, '').replace(/\s*\[[^\]]*\]/g, '');
  // Top-level brackets, judged on everything inside them (nested brackets included).
  let out = '';
  let depth = 0;
  let inner = '';
  for (const ch of s) {
    if (ch === '(' || ch === '（') {
      if (depth > 0) inner += ch;
      depth++;
    } else if ((ch === ')' || ch === '）') && depth > 0) {
      depth--;
      if (depth > 0) inner += ch;
      else {
        const t = inner.trim();
        if (t && t.length <= 14 && !HAN.test(t) && !NOISY.test(t) && !/[\d(（]/.test(t)) out = out.replace(/\s*$/, ' ') + `(${t})`;
        inner = '';
      }
    } else if (depth > 0) inner += ch;
    else out += ch;
  }
  s = out;
  return s.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim();
}

const wordsIn = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * A few core meanings of `senses`, joined with '; ' (≤ max parts, ≤ maxLen characters unless the first part alone is
 * longer). Meanings of up to 3 words are preferred, in dictionary order; a longer one is used only when nothing short
 * is left. '' when there is nothing usable.
 */
export function shortDef(senses: string[], max = 3, maxLen = 48): string {
  const parts: string[] = [];
  for (const sense of senses) {
    for (const raw of cleanPart(sense).split(/;\s*/)) {
      if (POINTER.test(raw.trim())) continue;
      const p = cleanPart(raw);
      if (!p || HAN.test(p) || parts.some((x) => x.toLowerCase() === p.toLowerCase())) continue;
      parts.push(p);
    }
  }
  if (parts.length === 0) return '';
  const short = parts.filter((p) => wordsIn(p) <= 3);
  const pool = short.length ? short : parts;
  const out: string[] = [];
  for (const p of pool) {
    if (out.length >= max) break;
    const next = [...out, p].join('; ');
    if (out.length > 0 && next.length > maxLen) break;
    out.push(p);
  }
  return out.join('; ');
}
