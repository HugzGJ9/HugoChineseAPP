// Pure parts of the HSK example pipeline (plan .claude/plans/2026-12-04-hsk-examples.md, D2–D7, WP1), no I/O.
// Tested in scripts/hsk/examples-lib.test.mjs; used by scripts/build-hsk.mjs and scripts/hsk/check-examples.mjs.
//   data/hsk/examples/<level>[-<part>].tsv (written rows) ─┐
//   public/dict/w shards (Tatoeba `x` / `xr` lists)       ─┴─ build-hsk ─▶ public/hsk/v1/x/<level>_<c>.json
// - Two sentences per word (PER_WORD): written rows always count, Tatoeba fills the slots left (D5).
// - Readings are never guessed (D3): one CC-CEDICT reading → `x`; several → only `xr[R]`, R = the gloss reading;
//   homographs (same word and reading on 2+ syllabus rows) get no Tatoeba pick.
// - segmentHsk is a deterministic DP over the HSK words (no Intl.Segmenter), so a cloud session and CI agree (D7).
// - Each sentence stores its pinyin `p` (D6), formatted by the app's own sentencePinyin.
import { SYLLABLE_LIST, hanCount } from '../lexicon-lib.mjs';
import { GOOD_CLASSES, LEVELS, readingClass } from './hsk-lib.mjs';
import { sentencePinyin } from '../../src/lib/pinyin.ts';

export const PER_WORD = 2, CHUNK = 200;
export const BOUNDS = { 1: [4, 14], 2: [4, 14], 3: [5, 16], 4: [5, 16], 5: [6, 20], 6: [6, 20], '7-9': [6, 22] };
export const chunkFile = (level, k, chunk = CHUNK) => `${level}_${Math.floor((k - 1) / chunk)}.json`;
export const EXAMPLES_HEADER = ['id', 'zh', 'pinyin', 'en', 'fr'];
export const MAX_EN = 120, MAX_FR = 140;
/** Written-row file names: 1…6 or 7-9, optional -part ([a-z0-9]+). */
export const FILE_NAME = /^(7-9|[1-6])(?:-([a-z0-9]+))?\.tsv$/;

const HAN = /\p{Script=Han}/u;
const MAX_WORD = 8;
const ZH_PUNCT = '，。！？、：；“”‘’（）《》…—·';
const ZH_OK = new RegExp(`^[\\p{Script=Han}${ZH_PUNCT}]+$`, 'u');
const ZH_END = /[。！？][”’]?$/;
const PY_OK = /^[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüńňǹ '’,.!?:;"()]+$/;
// Tones a written row may differ by from the row's reading: exact, 一/不 sandhi, erhua (neutral is not enough).
const WRITTEN_CLASSES = new Set(['exact', 'sandhi', 'erhua']);
const chars = (s) => [...s];
const levelIdx = (level) => LEVELS.indexOf(String(level));

/**
 * HSK rows (readTsv) → the lexicon of the segmentation and vocabulary check:
 * words: word → rows; level: row → level index (lowest of `level` and `also`); charLevel: char → lowest level index of
 * any HSK word containing it; homographs: ids of rows sharing word and num with another row; max: longest word.
 */
export function hskLexicon(rows) {
  const words = new Map();
  const level = new Map();
  const charLevel = new Map();
  const homographs = new Set();
  const byReading = new Map();
  let max = 1;
  for (const r of rows) {
    const lv = Math.min(levelIdx(r.level), ...(r.also ?? []).map(levelIdx).filter((x) => x >= 0));
    level.set(r, lv);
    let l = words.get(r.word);
    if (!l) words.set(r.word, (l = []));
    l.push(r);
    for (const c of chars(r.word)) if (!charLevel.has(c) || charLevel.get(c) > lv) charLevel.set(c, lv);
    max = Math.max(max, Math.min(MAX_WORD, chars(r.word).length));
    const k = `${r.word}\t${r.num}`;
    let h = byReading.get(k);
    if (!h) byReading.set(k, (h = []));
    h.push(r);
  }
  for (const h of byReading.values()) if (h.length > 1) for (const r of h) homographs.add(r.id);
  return { words, level, charLevel, homographs, max };
}

/** Level index of an HSK word read as `syls` (numbered, one per character; optional): matching rows first. */
function wordLevel(lex, word, syls) {
  const rows = lex.words.get(word);
  if (!rows) return -1;
  const lows = (list) => Math.min(...list.map((r) => lex.level.get(r)));
  if (syls && syls.length === chars(word).length && syls.every(Boolean)) {
    const reading = syls.join(' ');
    const m = rows.filter((r) => GOOD_CLASSES.has(readingClass(r.num, reading, word)));
    if (m.length) return lows(m);
  }
  return lows(rows);
}

/**
 * Splits a sentence into pieces (D7): each run of Han characters is cut into HSK words of 2–8 characters or single
 * characters; fewest pieces, then fewest pieces above `level`, then the longest first piece. Other characters are
 * one piece each (han: false).
 * syls (optional): numbered syllables, one per Han character of zh (written rows): an HSK word's level is then the
 * lowest level of the rows whose reading matches. word (optional): pieces equal to it are never above.
 * → [{ s, start (code point), han, word (an HSK word), above }]
 */
export function segmentHsk(zh, lex, level, { syls, word: self } = {}) {
  const L = levelIdx(level);
  const cps = chars(zh);
  const hanAt = []; // code point → index among the Han characters
  let h = 0;
  for (const c of cps) hanAt.push(HAN.test(c) ? h++ : -1);
  const pieceSyls = (a, b) => (syls ? syls.slice(hanAt[a], hanAt[a] + (b - a)) : undefined);
  const info = (a, b) => {
    const s = cps.slice(a, b).join('');
    const isWord = lex.words.has(s);
    let above = false;
    if (s !== self) {
      if (isWord) above = wordLevel(lex, s, pieceSyls(a, b)) > L;
      else {
        const cl = lex.charLevel.get(s);
        above = cl === undefined || cl > L;
      }
    }
    return { s, start: a, han: true, word: isWord, above };
  };
  const out = [];
  for (let i = 0; i < cps.length; ) {
    if (hanAt[i] < 0) {
      out.push({ s: cps[i], start: i, han: false, word: false, above: false });
      i++;
      continue;
    }
    let j = i;
    while (j < cps.length && hanAt[j] >= 0) j++;
    // DP over the run [i, j): best[p] = { n, above, pieces } for [p, j)
    const best = Array(j - i + 1).fill(null);
    best[j - i] = { n: 0, above: 0, pieces: [] };
    for (let p = j - 1; p >= i; p--) {
      for (let l = Math.min(lex.max, j - p); l >= 1; l--) {
        if (l > 1 && !lex.words.has(cps.slice(p, p + l).join(''))) continue;
        const rest = best[p + l - i];
        const piece = info(p, p + l);
        const cand = { n: rest.n + 1, above: rest.above + (piece.above ? 1 : 0), pieces: [piece, ...rest.pieces] };
        const cur = best[p - i];
        if (!cur || cand.n < cur.n || (cand.n === cur.n && cand.above < cur.above)) best[p - i] = cand;
      }
    }
    out.push(...best[0].pieces);
    i = j;
  }
  return out;
}

/** Code-point starts of the word in the pieces (strict match): 1–2 characters as a whole piece, 3+ anywhere. */
export function wordStarts(zh, word, pieces) {
  const n = chars(word).length;
  if (n <= 2) return pieces.filter((p) => p.s === word).map((p) => p.start);
  const cps = chars(zh);
  const out = [];
  for (let a = 0; a + n <= cps.length; a++) if (cps.slice(a, a + n).join('') === word) out.push(a);
  return out;
}

/** Han-character index of each code point (−1 for others). */
const hanIndex = (zh) => {
  let h = 0;
  return chars(zh).map((c) => (HAN.test(c) ? h++ : -1));
};

/** Length bounds for a word of `level` (D4/D7): [min, max] Han characters; min is at least the word length + 2. */
export function lengthBounds(level, word) {
  const [lo, hi] = BOUNDS[level];
  return [Math.max(lo, chars(word).length + 2), hi];
}

/** The `zh` rules (Data formats): messages, empty when fine. */
export function zhProblems(zh) {
  const p = [];
  if (!zh) return ['empty zh'];
  if (/\d|[０-９]/.test(zh)) p.push('zh has a digit (write numbers in hanzi)');
  if (/[A-Za-zＡ-Ｚａ-ｚ]/.test(zh)) p.push('zh has Latin letters');
  if (/\s/.test(zh)) p.push('zh has a space');
  const bad = [...new Set(chars(zh).filter((c) => !/\d|[A-Za-z\s]/.test(c) && !ZH_OK.test(c)))];
  if (bad.length) p.push(`zh has characters that are not allowed: ${bad.join(' ')}`);
  if (!ZH_END.test(zh)) p.push('zh must end with 。, ！ or ？ (optionally followed by ” or ’)');
  return p;
}

// ---------- written pinyin (Data formats) ----------

const SYL = new Set(SYLLABLE_LIST.split(' '));
const INTERJECTION = new Set(['m', 'n', 'ng', 'hm', 'hng']);
const TONED = {};
for (const [base, marks] of [['a', 'āáǎà'], ['e', 'ēéěè'], ['i', 'īíǐì'], ['o', 'ōóǒò'], ['u', 'ūúǔù'], ['v', 'ǖǘǚǜ']]) [...marks].forEach((c, i) => (TONED[c] = [base, i + 1]));
TONED['ń'] = ['n', 2];
TONED['ň'] = ['n', 3];
TONED['ǹ'] = ['n', 4];
TONED['ü'] = ['v', 0];
const MAX_READINGS = 256;

/** All splits of one apostrophe-free letter run into syllables, longest syllables first. → string[][] (numbered) */
function splitRun(run) {
  const letters = chars(run).map((c) => TONED[c] ?? [c, 0]);
  const m = letters.length;
  const memo = new Map();
  const from = (i) => {
    if (i === m) return [[]];
    if (memo.has(i)) return memo.get(i);
    const out = [];
    for (let l = Math.min(6, m - i); l >= 1; l--) {
      const part = letters.slice(i, i + l);
      const s = part.map((x) => x[0]).join('');
      if (!SYL.has(s)) continue;
      const tones = part.filter((x) => x[1]).map((x) => x[1]);
      if (tones.length > 1) continue;
      // standard pinyin: inside a word, a syllable starting with a, o or e needs an apostrophe before it
      if (i > 0 && /^[aoe]/.test(s)) continue;
      if (INTERJECTION.has(s) && !(i === 0 && l === m)) continue; // m, n, ng, hm, hng only as a whole word
      if (s === 'r' && i === 0) continue; // erhua r follows a syllable
      for (const rest of from(i + l)) if (out.length < MAX_READINGS) out.push([`${s}${tones[0] || 5}`, ...rest]);
    }
    memo.set(i, out);
    return out;
  };
  return from(0);
}

/**
 * A written row's pinyin → every reading with exactly n syllables (numbered, ü as v, neutral 5), and the apostrophe
 * problems. Splits backtrack: rènao is rè|nao (a syllable inside a word never starts with a, o or e without an
 * apostrophe), xī'ān needs its apostrophe, and an apostrophe before a consonant is a problem.
 */
export function writtenReadings(text, n) {
  const problems = [];
  const runs = []; // letter runs; an apostrophe splits a word into runs
  for (const word of text.normalize('NFC').toLowerCase().split(/[\s,.!?:;"()]+/)) {
    if (!word) continue;
    const parts = word.split(/['’]/);
    parts.forEach((r, k) => {
      if (k > 0) {
        if (!parts[k - 1] || !r) problems.push(`apostrophe at the edge of “${word}”`);
        else if (!/^[aoeāáǎàōóǒòēéěè]/.test(r)) problems.push(`apostrophe before “${chars(r)[0]}” in “${word}” (only before a, o, e)`);
      }
      if (r) runs.push(r);
    });
  }
  if (problems.length) return { readings: [], problems };
  // combine the runs' splits, keeping only totals that can still reach n
  const options = runs.map(splitRun);
  const minLeft = [];
  const maxLeft = [];
  for (let i = options.length; i >= 0; i--) {
    const o = options[i];
    minLeft[i] = i === options.length ? 0 : minLeft[i + 1] + (o.length ? Math.min(...o.map((x) => x.length)) : Infinity);
    maxLeft[i] = i === options.length ? 0 : maxLeft[i + 1] + (o.length ? Math.max(...o.map((x) => x.length)) : -Infinity);
  }
  const readings = [];
  const walk = (i, acc) => {
    if (readings.length >= MAX_READINGS) return;
    if (i === options.length) {
      if (acc.length === n) readings.push(acc);
      return;
    }
    for (const o of options[i]) {
      const total = acc.length + o.length;
      if (total + minLeft[i + 1] <= n && total + maxLeft[i + 1] >= n) walk(i + 1, [...acc, ...o]);
    }
  };
  walk(0, []);
  return { readings, problems };
}

/**
 * The pinyin rules (Data formats) → { syls, problems }; syls: numbered, one per Han character of zh, or null.
 * When several splits give n syllables, the first one that reads `word` as `num` wherever it occurs wins.
 */
export function pinyinProblems(pinyin, zh, { word, num } = {}) {
  const p = [];
  if (!pinyin) return { syls: null, problems: ['empty pinyin'] };
  if (/\d/.test(pinyin)) p.push('pinyin has a tone digit (use tone marks)');
  if (pinyin !== pinyin.toLowerCase()) p.push('pinyin has uppercase letters');
  const bad = [...new Set(chars(pinyin.toLowerCase()).filter((c) => !/\d/.test(c) && !PY_OK.test(c)))];
  if (bad.length) p.push(`pinyin has characters that are not allowed: ${bad.map((c) => `“${c}”`).join(' ')}`);
  if (p.length) return { syls: null, problems: p };
  const n = hanCount(zh);
  const { readings, problems } = writtenReadings(pinyin, n);
  if (problems.length) return { syls: null, problems };
  if (!readings.length) return { syls: null, problems: [`pinyin doesn't give exactly ${n} syllable(s), one per Han character`] };
  let syls = readings[0];
  if (word && num && readings.length > 1) {
    const han = chars(zh).filter((c) => HAN.test(c)).join('');
    const wn = chars(word).length;
    const at = [];
    for (let i = 0; i + wn <= chars(han).length; i++) if (chars(han).slice(i, i + wn).join('') === word) at.push(i);
    syls = readings.find((r) => at.every((i) => WRITTEN_CLASSES.has(readingClass(num, r.slice(i, i + wn).join(' '), word)))) ?? syls;
  }
  return { syls, problems: [] };
}

/** A written-rows file → { level, rows: [{ line, id, zh, pinyin, en, fr }], problems }. Throws on a bad name or header. */
export function parseExamplesTsv(text, file) {
  const base = String(file).split(/[\\/]/).pop();
  const m = FILE_NAME.exec(base);
  if (!m) throw new Error(`${base}: the name must be <level>[-<part>].tsv, level 1…6 or 7-9, part [a-z0-9]+`);
  const lines = text.replace(/^﻿/, '').normalize('NFC').split('\n');
  const rows = [];
  const problems = [];
  let header = false;
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (!line.trim() || line.startsWith('#')) return;
    if (!header) {
      if (line !== EXAMPLES_HEADER.join('\t')) throw new Error(`${base}:${i + 1}: header is "${line}", expected "${EXAMPLES_HEADER.join('\\t')}"`);
      header = true;
      return;
    }
    const c = line.split('\t');
    if (c.length !== EXAMPLES_HEADER.length) {
      problems.push(`${base}:${i + 1} ${c[0] ?? ''}: ${c.length} columns, expected ${EXAMPLES_HEADER.length} (${EXAMPLES_HEADER.join(', ')})`);
      return;
    }
    rows.push({ line: i + 1, ...Object.fromEntries(EXAMPLES_HEADER.map((h, k) => [h, c[k]])) });
  });
  return { level: m[1], rows, problems };
}

/**
 * Checks written rows (D7) against the HSK rows. files: [{ name, text }]; aliases: Map old id → id; lex: hskLexicon.
 * → { byId: Map<id, [{ file, line, zh, pinyin, en, fr }]> (file order), problems, warnings }. Each problem reads
 * `file:line id: message`.
 */
export function checkExamples(files, { rows, aliases = new Map(), lex = hskLexicon(rows) }) {
  const byIdRow = new Map(rows.map((r) => [r.id, r]));
  const byId = new Map();
  const seen = new Map(); // id → zh of every row, valid or not (the PER_WORD limit counts them all)
  const problems = [];
  const warnings = [];
  for (const { name, text } of [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const base = String(name).split(/[\\/]/).pop();
    let parsed;
    try {
      parsed = parseExamplesTsv(text, base);
    } catch (err) {
      problems.push(err.message);
      continue;
    }
    const fileStart = problems.length;
    problems.push(...parsed.problems);
    for (const x of parsed.rows) {
      const at = `${base}:${x.line} ${x.id}`;
      const bad = (msg) => problems.push(`${at}: ${msg}`);
      let id = x.id;
      if (!byIdRow.has(id) && aliases.has(id)) {
        warnings.push(`${at}: old id, read as ${aliases.get(id)}`);
        id = aliases.get(id);
      }
      const row = byIdRow.get(id);
      if (!row) {
        bad('unknown id (copy it from the gap list)');
        continue;
      }
      const before = problems.length;
      if (row.level !== parsed.level) bad(`id of level ${row.level}, in a level ${parsed.level} file`);
      let all = seen.get(id);
      if (!all) seen.set(id, (all = []));
      if (all.length >= PER_WORD) bad(`more than ${PER_WORD} rows for this id`);
      if (all.includes(x.zh)) bad('the same zh twice for this id');
      all.push(x.zh);
      for (const [k, max] of [['en', MAX_EN], ['fr', MAX_FR]]) {
        if (!x[k].trim()) bad(`empty ${k}`);
        else if (x[k] !== x[k].trim()) bad(`${k} has leading or trailing spaces`);
        else if (chars(x[k]).length > max) bad(`${k} is longer than ${max} characters`);
      }
      const zp = zhProblems(x.zh);
      for (const m of zp) bad(m);
      const n = hanCount(x.zh);
      const [lo, hi] = lengthBounds(row.level, row.word);
      if (n < lo || n > hi) bad(`${n} Han characters, expected ${lo}–${hi} for a level ${row.level} word`);
      const { syls, problems: pp } = pinyinProblems(x.pinyin, x.zh, { word: row.word, num: row.num });
      for (const m of pp) bad(m);
      if (x.zh) {
        const pieces = segmentHsk(x.zh, lex, row.level, { syls: syls ?? undefined, word: row.word });
        const starts = wordStarts(x.zh, row.word, pieces);
        if (!starts.length) bad(`doesn't contain ${row.word} as a word`);
        if (syls) {
          const hi2 = hanIndex(x.zh);
          const wn = chars(row.word).length;
          for (const s of starts) {
            const got = syls.slice(hi2[s], hi2[s] + wn).join(' ');
            const cls = readingClass(row.num, got, row.word);
            if (!WRITTEN_CLASSES.has(cls)) bad(`${row.word} is read "${got}", the row says "${row.num}" (${cls})`);
          }
        }
        const above = pieces.filter((p) => p.above).map((p) => p.s);
        if (above.length) bad(`above level ${row.level}: ${[...new Set(above)].join(' ')}`);
      }
      if (problems.length === before) {
        let list = byId.get(id);
        if (!list) byId.set(id, (list = []));
        list.push({ file: base, line: x.line, zh: x.zh, pinyin: x.pinyin, en: x.en, fr: x.fr });
      }
    }
    // this file's problems in line order (column-count problems come from the parser, before the rows)
    const lineOf = (m) => Number(/^[^:]*:(\d+)/.exec(m)?.[1] ?? 0);
    const mine = problems.splice(fileStart).map((m, i) => [lineOf(m), i, m]);
    problems.push(...mine.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]));
  }
  return { byId, problems, warnings };
}

/**
 * D3–D5 Tatoeba pick for one row. entry: the dict/w shard entry of the word ({ e, x, xr }); sentence(i) → [id, zh, en,
 * fr]; reading: the CC-CEDICT reading of the row's gloss (pickGloss); skip: Set of Tatoeba ids; need: slots left;
 * written: zh of the written rows (never picked twice).
 * → { picks: [{ t, zh, en, fr }], why (when short: 'homograph' | 'reading' | 'none' | 'filtered'), skipped: ids }.
 */
export function pickTatoeba({ row, entry, sentence, reading, lex, skip = new Set(), need = PER_WORD, written = [] }) {
  const skipped = [];
  if (need <= 0) return { picks: [], skipped };
  if (lex.homographs.has(row.id)) return { picks: [], why: 'homograph', skipped };
  const readings = [...new Set((entry?.e ?? []).map((x) => x[0]))];
  let cands;
  if (readings.length <= 1) cands = entry?.x ?? [];
  else {
    cands = reading ? entry?.xr?.[reading] : undefined;
    if (!cands) return { picks: [], why: 'reading', skipped };
  }
  if (!cands.length) return { picks: [], why: 'none', skipped };
  const [lo, hi] = lengthBounds(row.level, row.word);
  const seen = new Set(written);
  const inLevel = [];
  const rest = [];
  for (const i of cands) {
    const s = sentence(i);
    if (!s) continue;
    const [t, zh, en, fr] = s;
    if (!en || !fr) continue;
    const n = hanCount(zh);
    if (n < lo || n > hi) continue;
    if (skip.has(Number(t))) {
      skipped.push(Number(t));
      continue;
    }
    if (seen.has(zh)) continue;
    seen.add(zh);
    const pick = { t: Number(t), zh, en, fr };
    const above = segmentHsk(zh, lex, row.level, { word: row.word }).some((p) => p.above);
    (above ? rest : inLevel).push(pick);
  }
  const picks = [...inLevel, ...rest].slice(0, need);
  const out = { picks, skipped };
  if (picks.length < need) out.why = cands.length < need ? 'none' : 'filtered';
  return out;
}

/** Numbered syllables of a row's reading ('yi4 dian3 r5' → ['yi4', 'dian3', 'r5']). */
const numSyls = (num) => num.trim().split(/\s+/).filter(Boolean);

/**
 * D6 pinyin of a Tatoeba pick, or undefined when there is no pinyin function (pinyin-pro's `pinyin`).
 * 1. pinyin-pro on the sentence (the app's examplePinyin options);
 * 2. multi-character HSK words with one syllabus reading take it (péngyou), longest first, left to right;
 * 3. at each occurrence of the word, the row's reading, unless pinyin-pro's is exact, sandhi, erhua or neutral;
 * 4. sentencePinyin formats the line.
 */
export function pickPinyin({ zh, row, lex, pinyin }) {
  if (!pinyin) return undefined;
  const nums = pinyin(zh, { toneType: 'num', type: 'array', v: true, nonZh: 'removed' }).map((x) => String(x).replace(/0$/, '5'));
  const han = chars(zh).filter((c) => HAN.test(c));
  if (nums.length === han.length) {
    for (let i = 0; i < han.length; ) {
      let used = 0;
      for (let l = Math.min(lex.max, han.length - i); l >= 2; l--) {
        const w = han.slice(i, i + l).join('');
        const rs = lex.words.get(w);
        if (!rs) continue;
        const one = [...new Set(rs.map((r) => r.num))];
        const syl = one.length === 1 ? numSyls(one[0]) : null;
        if (syl && syl.length === l) {
          syl.forEach((x, k) => (nums[i + k] = x));
          used = l;
          break;
        }
      }
      i += used || 1;
    }
    const want = numSyls(row.num);
    const wn = chars(row.word).length;
    if (want.length === wn) {
      const hi = hanIndex(zh);
      for (const s of wordStarts(zh, row.word, segmentHsk(zh, lex, row.level, { word: row.word }))) {
        const at = hi[s];
        const got = nums.slice(at, at + wn).join(' ');
        if (!GOOD_CLASSES.has(readingClass(row.num, got, row.word))) want.forEach((x, k) => (nums[at + k] = x));
      }
    }
  }
  return sentencePinyin(zh, () => nums);
}

/**
 * Where pinyin-pro reads a written row differently (check-examples warnings): numbered syllables per Han character,
 * ignoring the word's own occurrences, 一/不 tone changes, neutral tones and erhua 儿.
 * → [{ i (Han index), ch, written, theirs }]
 */
export function pinyinDiffs({ zh, syls, theirs, row, lex }) {
  const han = chars(zh).filter((c) => HAN.test(c));
  if (!syls || syls.length !== han.length || theirs.length !== han.length) return [];
  const skip = new Set();
  const hi = hanIndex(zh);
  const wn = chars(row.word).length;
  for (const s of wordStarts(zh, row.word, segmentHsk(zh, lex, row.level, { syls, word: row.word }))) for (let k = 0; k < wn; k++) skip.add(hi[s] + k);
  const split = (x) => {
    const m = /^([a-zv]+)([0-5])$/.exec(String(x).toLowerCase());
    return m ? [m[1], m[2] === '0' ? 5 : Number(m[2])] : [String(x), 0];
  };
  const out = [];
  han.forEach((ch, i) => {
    if (skip.has(i)) return;
    const [a, ta] = split(syls[i]);
    const [b, tb] = split(theirs[i]);
    if (a === b && (ta === tb || ta === 5 || tb === 5 || ch === '一' || ch === '不')) return;
    if (ch === '儿' && a === 'r') return;
    out.push({ i, ch, written: syls[i], theirs: theirs[i] });
  });
  return out;
}
