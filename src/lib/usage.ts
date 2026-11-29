// Near-synonyms and usage context for the word panel (plan 2026-11-29 similar-words v3). Pure, offline.
// - meaningOverlap: how many meaning words two dictionary entries share (their first senses only), so "Similar words"
//   keeps only words with almost the same meaning.
// - usagePatterns: the word's common neighbours in its own example sentences (什么类型, 种类很多): context, not sentences.
import { words } from './register';

/** Meaningful words shared by the first `n` senses of each list (0 = no shared meaning). */
export function meaningOverlap(head: string[], other: string[], n = 3): number {
  const a = new Set<string>();
  for (const s of head.slice(0, n)) for (const w of words(s)) a.add(w);
  const b = new Set<string>();
  for (const s of other.slice(0, n)) for (const w of words(s)) b.add(w);
  let k = 0;
  for (const w of b) if (a.has(w)) k++;
  return k;
}

const HAN = /\p{Script=Han}/u;
/** Neighbours that say nothing about usage on their own. */
const FILLER = new Set([...'的了吗呢吧啊呀嘛是也都就和跟在我你您他她它们这那个一不没很太还又才把被给对说']);

/**
 * The word's most common neighbours in `sentences`, as whole chunks ('什么类型', '种类很多'), best first (≤ max).
 * A chunk counts once per sentence and must appear in at least `min` sentences; a one-character neighbour that is
 * filler (的, 了, 我…) is skipped (two filler characters too), and a one-character chunk gives way to a two-character one seen as often.
 */
export function usagePatterns(word: string, sentences: string[], max = 3, min = 2): string[] {
  const w = word.trim();
  if (!w) return [];
  const count = new Map<string, number>();
  for (const zh of sentences) {
    const seen = new Set<string>();
    const chars = [...zh];
    const wc = [...w];
    for (let i = 0; i + wc.length <= chars.length; i++) {
      if (chars.slice(i, i + wc.length).join('') !== w) continue;
      const before: string[] = [];
      for (let j = i - 1; j >= 0 && before.length < 2 && HAN.test(chars[j]); j--) before.unshift(chars[j]);
      const after: string[] = [];
      for (let j = i + wc.length; j < chars.length && after.length < 2 && HAN.test(chars[j]); j++) after.push(chars[j]);
      const add = (c: string, solo?: string) => {
        if (solo && FILLER.has(solo)) return;
        seen.add(c);
      };
      if (before.length) add(before[before.length - 1] + w, before[before.length - 1]);
      if (before.length === 2 && !(FILLER.has(before[0]) && FILLER.has(before[1]))) add(before.join('') + w);
      if (after.length) add(w + after[0], after[0]);
      if (after.length === 2 && !(FILLER.has(after[0]) && FILLER.has(after[1]))) add(w + after.join(''));
    }
    for (const c of seen) count.set(c, (count.get(c) ?? 0) + 1);
  }
  const all = [...count.entries()].filter(([, n]) => n >= min);
  // Drop a chunk when a longer chunk containing it is seen as often.
  const kept = all.filter(([c, n]) => !all.some(([d, m]) => d !== c && d.length > c.length && d.includes(c) && m >= n));
  kept.sort((x, y) => y[1] - x[1] || y[0].length - x[0].length);
  return kept.slice(0, max).map(([c]) => c);
}
