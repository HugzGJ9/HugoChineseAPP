// Short definitions written for the word panel (Hugo, 2026-11-29): public/dict/d/<shard>.json, built by
// scripts/build-defs.mjs from data/defs/*.tsv. Shard = sum of code points % 16 (must match the script).
// A missing file or word gives null: the panel then falls back to shortDef of the dictionary senses.

/** s: written near-synonyms (data/similar, 2026-11-30): [near, numbered pinyin, how it differs (en), (fr)], best first. */
export interface WordDef { en: string; eu?: string; fr?: string; fu?: string; s?: [string, string, string, string][] }

const SHARDS = 16;
export const defShard = (w: string) => [...w].reduce((n, c) => n + (c.codePointAt(0) ?? 0), 0) % SHARDS;

const cache = new Map<number, Promise<Record<string, WordDef> | null>>();

function loadShard(n: number): Promise<Record<string, WordDef> | null> {
  let p = cache.get(n);
  if (!p) {
    p = fetch(new URL(`${import.meta.env.BASE_URL}dict/d/${n.toString(16)}.json`, location.href).href)
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, WordDef>>) : null))
      .catch(() => null);
    // A failed fetch (offline before the first download) is retried next time.
    p.then((v) => v === null && cache.delete(n));
    cache.set(n, p);
  }
  return p;
}

/** The written definition of `word`, or null. */
export async function wordDef(word: string): Promise<WordDef | null> {
  const w = word.trim();
  if (!w) return null;
  const s = await loadShard(defShard(w));
  const d = s?.[w];
  return d && typeof d.en === 'string' ? d : null;
}

/** Definition and usage line in the app language (French falls back to English, tagged). */
export function defText(d: WordDef, lang: 'en' | 'fr'): { def: string; use?: string; tag?: 'EN' } {
  if (lang === 'fr' && d.fr) return { def: d.fr, use: d.fu };
  return { def: d.en, use: d.eu, tag: lang === 'fr' ? 'EN' : undefined };
}

/** Written near-synonyms of a definition, valid rows only, with the difference line in the app language. */
export function nearWords(d: WordDef | null, lang: 'en' | 'fr'): { word: string; pinyinNum: string; text: string }[] {
  if (!d || !Array.isArray(d.s)) return [];
  return d.s
    .filter((x) => Array.isArray(x) && x.length >= 4 && x.every((v) => typeof v === 'string') && x[0])
    .map(([word, pinyinNum, en, fr]) => ({ word, pinyinNum, text: lang === 'fr' && fr ? fr : en }));
}
