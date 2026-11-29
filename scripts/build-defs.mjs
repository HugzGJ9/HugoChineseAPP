// Builds public/dict/d/ (16 shards + index.json) from data/defs/*.tsv: short definitions written for the word panel
// (Hugo, 2026-11-29). TSV columns: word, en, en usage, fr, fr usage; '#' lines are comments. Runtime: src/lib/defs.ts.
// Shard = sum of the word's code points % 16 (defShard in defs.ts must match).
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEF_SHARDS = 16;
export const defShard = (w) => [...w].reduce((n, c) => n + c.codePointAt(0), 0) % DEF_SHARDS;

export function parseDefs(text, file = '') {
  const out = new Map();
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.startsWith('#')) return;
    const [w, en, enUse, fr, frUse] = line.split('\t').map((x) => (x ?? '').trim());
    if (!w || !en) throw new Error(`${file}:${i + 1}: word and English definition are required`);
    const e = { en };
    if (enUse) e.eu = enUse;
    if (fr) e.fr = fr;
    if (frUse) e.fu = frUse;
    out.set(w, e);
  });
  return out;
}

const SRC = 'data/defs';
const OUT = 'public/dict/d';
if (process.argv[1] && process.argv[1].endsWith('build-defs.mjs')) {
  const all = new Map();
  for (const f of readdirSync(SRC).filter((x) => x.endsWith('.tsv')).sort()) {
    for (const [w, e] of parseDefs(readFileSync(join(SRC, f), 'utf8'), f)) all.set(w, e);
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const shards = Array.from({ length: DEF_SHARDS }, () => ({}));
  for (const [w, e] of all) shards[defShard(w)][w] = e;
  shards.forEach((s, i) => writeFileSync(join(OUT, `${i.toString(16)}.json`), JSON.stringify(s)));
  writeFileSync(join(OUT, 'index.json'), JSON.stringify({ v: 1, shards: DEF_SHARDS, words: all.size }));
  console.log(`defs: ${all.size} words → ${OUT}`);
}
