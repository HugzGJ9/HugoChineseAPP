// Pure parts of the HSK 3.0 list pipeline (plan .claude/plans/2026-12-02-hsk30-lists.md, D2–D4, D11, WP1), no I/O.
// Tested in scripts/hsk/hsk-lib.test.mjs.
//   pinned upstream ──syllabus-harukicoder.mjs──▶ data/hsk/hsk30-2025.tsv (committed) ──build-hsk.mjs──▶ public/hsk/v1/
// - parseUpstream / parseCrossCheck read the two pinned source files and fail loudly on any surprise (counts, order,
//   header, non-Han words). A new upstream needs a new parser and adapter, never a silent change here.
// - normalize turns upstream rows into TSV rows: numbered reading (the app's own parsePinyin), ids (D3), alt readings.
// - crossCheck compares with the second source: the (entry, level) multisets and `also` levels must be equal; differing
//   pinyin is kept in `xc` and reported, never "fixed".
// - Ids are frozen: checkIdStability refuses a changed id unless aliases.tsv has the old → new line, and refuses reuse.
// - readingClass / pickGloss choose which CC-CEDICT reading gives the meaning. The printed pinyin is never changed.
import { parsePinyin, toNumbered, toToneless } from '../../src/lib/pinyin.ts';
import { shortDef } from '../../src/lib/shortdef.ts';

export const LEVELS = ['1', '2', '3', '4', '5', '6', '7-9'];
export const LEVEL_COUNTS = { 1: 300, 2: 200, 3: 500, 4: 1000, 5: 1600, 6: 1800, '7-9': 5600 };
export const TSV_COLUMNS = ['n', 'level', 'also', 'word', 'hom', 'pinyin', 'alt', 'num', 'id', 'pos', 'xc'];
export const UPSTREAM_HEADER = ['index', 'level', 'also', 'entry', 'word', 'pinyin', 'pos'];
export const XCHECK_HEADER = ['type', 'word', 'pinyin', 'cixing', 'sort', 'levelName'];
export const OVERRIDE_FIELDS = ['en', 'fa', 'reading'];

const HAN_ONLY = /^\p{Script=Han}+$/u;
const total = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
const chars = (s) => [...s];

class ListError extends Error {
  constructor(what, problems) {
    const shown = problems.slice(0, 25);
    super(`${what}: ${problems.length} problem(s)\n  ${shown.join('\n  ')}${problems.length > shown.length ? `\n  … ${problems.length - shown.length} more` : ''}`);
    this.problems = problems;
  }
}

/** Lines of a text file, BOM and trailing empty lines removed. */
function lines(text) {
  const l = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  while (l.length && l[l.length - 1] === '') l.pop();
  return l;
}

/** Common checks of a list of { n, level } rows in file order: levels in order, counts per level, total. */
function checkLevels(rows, counts, problems) {
  let last = -1;
  const seen = Object.fromEntries(LEVELS.map((l) => [l, 0]));
  for (const r of rows) {
    const k = LEVELS.indexOf(r.level);
    if (k < 0) continue; // reported by the caller
    if (k < last) problems.push(`row ${r.n}: level ${r.level} after level ${LEVELS[last]} (levels must be in order)`);
    last = Math.max(last, k);
    seen[r.level]++;
  }
  for (const l of LEVELS) if (seen[l] !== (counts[l] ?? 0)) problems.push(`level ${l}: ${seen[l]} rows, expected ${counts[l] ?? 0}`);
  if (rows.length !== total(counts)) problems.push(`${rows.length} rows, expected ${total(counts)}`);
}

/**
 * harukicoder/hsk30 corpus/syllabus2025/syllabus2025_entries.tsv → rows
 * { n, level, also: string[], entry, word, hom, readings: string[], pos } in file order. Throws on any problem.
 */
export function parseUpstream(text, { counts = LEVEL_COUNTS } = {}) {
  const l = lines(text);
  const problems = [];
  if (l[0] !== UPSTREAM_HEADER.join('\t')) throw new ListError('upstream', [`header is "${l[0]}", expected "${UPSTREAM_HEADER.join('\\t')}"`]);
  const rows = [];
  l.slice(1).forEach((line, i) => {
    const at = `line ${i + 2}`;
    const c = line.split('\t');
    if (c.length !== UPSTREAM_HEADER.length) return problems.push(`${at}: ${c.length} columns, expected ${UPSTREAM_HEADER.length}`);
    const [index, level, also, entry, word, pinyin, pos] = c.map((x) => x.trim());
    const n = Number(index);
    if (!/^\d+$/.test(index) || n !== i + 1) problems.push(`${at}: index ${index}, expected ${i + 1}`);
    if (!LEVELS.includes(level)) problems.push(`${at}: unknown level "${level}"`);
    const alsoList = also ? also.split(',').map((x) => x.trim()) : [];
    for (const a of alsoList) if (!LEVELS.includes(a) || a === level) problems.push(`${at}: bad also level "${a}"`);
    if (new Set(alsoList).size !== alsoList.length) problems.push(`${at}: repeated also level`);
    if (!HAN_ONLY.test(word)) problems.push(`${at}: word "${word}" is not Han characters only`);
    const m = entry.startsWith(word) ? /^(\d*)$/.exec(entry.slice(word.length)) : null;
    if (!m) problems.push(`${at}: entry "${entry}" is not the word plus an optional homograph number`);
    const readings = pinyin.split('/').map((x) => x.trim());
    if (readings.some((x) => !x)) problems.push(`${at}: empty pinyin`);
    rows.push({ n, level, also: alsoList, entry, word, hom: m ? m[1] : '', readings, pos });
  });
  checkLevels(rows, counts, problems);
  if (problems.length) throw new ListError('upstream', problems);
  return rows;
}

const XC_LEVEL = { 一级: '1', 二级: '2', 三级: '3', 四级: '4', 五级: '5', 六级: '6', '七-九级': '7-9' };

/** "四级（五级）（七-九级）" → { level: '4', also: ['5', '7-9'] }; null when it doesn't parse. */
export function parseLevelName(s) {
  const m = /^([^（）]+)((?:（[^（）]+）)*)$/.exec(s.trim());
  if (!m || !XC_LEVEL[m[1]]) return null;
  const also = [...m[2].matchAll(/（([^（）]+)）/g)].map((x) => XC_LEVEL[x[1]]);
  return also.every(Boolean) ? { level: XC_LEVEL[m[1]], also } : null;
}

/** One CSV line (RFC 4180 quotes). */
function csvFields(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') out.push(cur), (cur = '');
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * profesorm/hsk30 data/hsk_vocabulary.csv → rows { entry, pinyin, pos, level, also } in file order. `word` there is the
 * entry (homograph digits included). Throws on any problem.
 */
export function parseCrossCheck(text, { counts = LEVEL_COUNTS } = {}) {
  const l = lines(text);
  if (l[0] !== XCHECK_HEADER.join(',')) throw new ListError('cross-check', [`header is "${l[0]}", expected "${XCHECK_HEADER.join(',')}"`]);
  const problems = [];
  const rows = [];
  l.slice(1).forEach((line, i) => {
    const at = `line ${i + 2}`;
    const c = csvFields(line);
    if (c.length !== XCHECK_HEADER.length) return problems.push(`${at}: ${c.length} fields, expected ${XCHECK_HEADER.length}`);
    const lv = parseLevelName(c[5]);
    if (!lv) return problems.push(`${at}: unknown levelName "${c[5]}"`);
    rows.push({ n: i + 1, entry: c[1].trim(), pinyin: c[2].trim(), pos: c[3].trim(), ...lv });
  });
  if (problems.length) throw new ListError('cross-check', problems);
  checkLevels(rows, counts, problems);
  if (problems.length) throw new ListError('cross-check', problems);
  return rows;
}

/** Parsed syllables of a printed reading; null unless it parses with one syllable per character (erhua r counted). */
export function syllablesOf(pinyin, word) {
  const p = parsePinyin(pinyin);
  return p.ok && p.syls.length === chars(word).length ? p.syls : null;
}

/**
 * D3 id. Base `v:${word}|${toneless}` (the id an Excel import gives the same word and reading). Inside a collision
 * group (2+ rows with the same base): `~<tone digits>[.<homograph digit>]`.
 */
export function hskId(word, syls, { group = false, hom = '' } = {}) {
  const base = `v:${word}|${toToneless(syls)}`;
  if (!group) return base;
  return `${base}~${syls.map((s) => s.t).join('')}${hom ? `.${hom}` : ''}`;
}

/** Sets `id` on rows that have `word`, `hom` and `syls`. Throws on a duplicate id. Returns the collision groups. */
export function assignIds(rows) {
  const byBase = new Map();
  for (const r of rows) {
    const b = hskId(r.word, r.syls);
    let g = byBase.get(b);
    if (!g) byBase.set(b, (g = []));
    g.push(r);
  }
  const groups = [];
  for (const g of byBase.values()) {
    for (const r of g) r.id = hskId(r.word, r.syls, { group: g.length > 1, hom: r.hom });
    if (g.length > 1) groups.push(g);
  }
  const seen = new Map();
  const problems = [];
  for (const r of rows) {
    if (seen.has(r.id)) problems.push(`duplicate id ${r.id} (rows ${seen.get(r.id)} and ${r.n})`);
    else seen.set(r.id, r.n);
  }
  if (problems.length) throw new ListError('ids', problems);
  return groups;
}

/**
 * Upstream rows → TSV rows (TSV_COLUMNS, `also` and `alt` as arrays, `xc` empty). Every reading must parse with
 * one syllable per character; ids per D3. Throws on any problem.
 */
export function normalize(upRows) {
  const problems = [];
  const rows = upRows.map((u) => {
    const [pinyin, ...alt] = u.readings;
    const syls = syllablesOf(pinyin, u.word);
    if (!syls) problems.push(`row ${u.n} ${u.entry}: reading "${pinyin}" doesn't parse as ${chars(u.word).length} syllable(s)`);
    for (const a of alt) if (!syllablesOf(a, u.word)) problems.push(`row ${u.n} ${u.entry}: alt reading "${a}" doesn't parse`);
    return { n: u.n, level: u.level, also: u.also, word: u.word, hom: u.hom, pinyin, alt, num: syls ? toNumbered(syls, ' ') : '', id: '', pos: u.pos, xc: '', syls };
  });
  if (problems.length) throw new ListError('readings', problems);
  const groups = assignIds(rows);
  for (const r of rows) delete r.syls;
  return { rows, groups };
}

const SEPS = /[\s'’‘\-·]/g;
/** How two printed readings differ: 'punctuation' (separators only), 'tone' (same letters) or 'letters'. */
export function pinyinDiffKind(a, b) {
  if (a.replace(SEPS, '') === b.replace(SEPS, '')) return 'punctuation';
  const pa = parsePinyin(a);
  const pb = parsePinyin(b);
  if (pa.ok && pb.ok && toToneless(pa.syls) === toToneless(pb.syls)) return 'tone';
  return 'letters';
}

/**
 * Compares normalized rows with cross-check rows. Each (entry, level) must appear as often in both, with the same
 * `also` levels; otherwise it throws. Within one (entry, level), equal readings pair first, then the rest in order.
 * Sets `xc` (their printed reading) where the readings differ and returns those differences.
 */
export function crossCheck(rows, xcRows) {
  const key = (entry, level) => `${entry}\t${level}`;
  const theirs = new Map();
  for (const x of xcRows) {
    const k = key(x.entry, x.level);
    let l = theirs.get(k);
    if (!l) theirs.set(k, (l = []));
    l.push(x);
  }
  const ours = new Map();
  for (const r of rows) {
    const k = key(r.word + r.hom, r.level);
    let l = ours.get(k);
    if (!l) ours.set(k, (l = []));
    l.push(r);
  }
  const problems = [];
  for (const k of new Set([...ours.keys(), ...theirs.keys()])) {
    const a = ours.get(k) ?? [];
    const b = theirs.get(k) ?? [];
    if (a.length !== b.length) problems.push(`${k.replace('\t', ' level ')}: ${a.length} row(s) here, ${b.length} in the cross-check`);
  }
  if (problems.length) throw new ListError('cross-check (entry, level)', problems);
  const diffs = [];
  for (const [k, a] of ours) {
    const left = [...theirs.get(k)];
    const printed = (r) => [r.pinyin, ...r.alt].join('/');
    const pairs = new Map();
    for (const r of a) {
      const i = left.findIndex((x) => x.pinyin === printed(r));
      if (i >= 0) pairs.set(r, left.splice(i, 1)[0]);
    }
    for (const r of a) if (!pairs.has(r)) pairs.set(r, left.shift());
    for (const [r, x] of pairs) {
      if (x.also.join(',') !== r.also.join(',')) problems.push(`row ${r.n} ${r.word}${r.hom}: also "${r.also.join(',')}" here, "${x.also.join(',')}" in the cross-check`);
      if (x.pinyin !== printed(r)) {
        r.xc = x.pinyin;
        diffs.push({ n: r.n, level: r.level, word: r.word, hom: r.hom, ours: printed(r), theirs: x.pinyin, kind: pinyinDiffKind(printed(r), x.pinyin) });
      }
    }
  }
  if (problems.length) throw new ListError('cross-check (also levels)', problems);
  return diffs.sort((x, y) => x.n - y.n);
}

/**
 * Frozen ids (D3): a row with the same (word, num, hom) as a previous row keeps its id, unless aliases has old → new;
 * an id of the previous list is never given to a different (word, num, hom). Returns the problems (empty = fine).
 */
export function checkIdStability(prevRows, rows, aliases = new Map()) {
  const k = (r) => `${r.word}\t${r.num}\t${r.hom}`;
  const prevByKey = new Map(prevRows.map((r) => [k(r), r.id]));
  const prevById = new Map(prevRows.map((r) => [r.id, k(r)]));
  const problems = [];
  for (const r of rows) {
    const old = prevByKey.get(k(r));
    if (old !== undefined && old !== r.id && aliases.get(old) !== r.id) {
      problems.push(`row ${r.n} ${r.word} ${r.num}: id would change ${old} → ${r.id}; add "${old}\t${r.id}\t<reason>" to data/hsk/aliases.tsv first`);
    }
    const owner = prevById.get(r.id);
    if (owner !== undefined && owner !== k(r)) problems.push(`row ${r.n} ${r.word} ${r.num}: id ${r.id} belonged to another word (${owner.replace(/\t/g, ' ')}); ids are never reused`);
  }
  return problems;
}

// ---------- TSV files ----------

/** Rows → data/hsk/hsk30-2025.tsv text. `meta` becomes `# key: value` lines at the top. */
export function writeTsv(rows, meta = {}) {
  const out = Object.entries(meta).map(([key, v]) => `# ${key}: ${v}`);
  out.push(TSV_COLUMNS.join('\t'));
  for (const r of [...rows].sort((a, b) => a.n - b.n)) {
    const cells = TSV_COLUMNS.map((c) => {
      const v = r[c];
      const s = c === 'also' ? v.join(',') : c === 'alt' ? v.join('/') : String(v ?? '');
      if (/[\t\r\n]/.test(s)) throw new Error(`row ${r.n}: ${c} contains a tab or line break`);
      return s;
    });
    out.push(cells.join('\t'));
  }
  return out.join('\n') + '\n';
}

/** data/hsk/hsk30-2025.tsv text → { meta, rows }. Throws on a malformed file (header, column count, order, levels). */
export function readTsv(text) {
  const l = lines(text);
  const meta = {};
  let i = 0;
  for (; i < l.length && l[i].startsWith('#'); i++) {
    const m = /^#\s*([\w-]+):\s?(.*)$/.exec(l[i]);
    if (m) meta[m[1]] = m[2];
  }
  if (l[i] !== TSV_COLUMNS.join('\t')) throw new Error(`HSK TSV: header is "${l[i]}", expected "${TSV_COLUMNS.join('\\t')}"`);
  const rows = [];
  const problems = [];
  for (let j = i + 1; j < l.length; j++) {
    const c = l[j].split('\t');
    if (c.length !== TSV_COLUMNS.length) {
      problems.push(`line ${j + 1}: ${c.length} columns, expected ${TSV_COLUMNS.length}`);
      continue;
    }
    const r = Object.fromEntries(TSV_COLUMNS.map((name, k) => [name, c[k]]));
    r.n = Number(r.n);
    r.also = r.also ? r.also.split(',') : [];
    r.alt = r.alt ? r.alt.split('/') : [];
    if (!Number.isInteger(r.n) || r.n < 1) problems.push(`line ${j + 1}: bad n "${c[0]}"`);
    else if (rows.length && r.n <= rows[rows.length - 1].n) problems.push(`line ${j + 1}: n ${r.n} not after ${rows[rows.length - 1].n}`);
    if (!LEVELS.includes(r.level)) problems.push(`line ${j + 1}: bad level "${r.level}"`);
    for (const a of r.also) if (!LEVELS.includes(a)) problems.push(`line ${j + 1}: bad also level "${a}"`);
    if (!HAN_ONLY.test(r.word)) problems.push(`line ${j + 1}: bad word "${r.word}"`);
    if (!/^\d*$/.test(r.hom)) problems.push(`line ${j + 1}: bad hom "${r.hom}"`);
    if (!r.pinyin || !/^[a-z1-5]+( [a-z1-5]+)*$/.test(r.num) || !r.id.startsWith('v:')) problems.push(`line ${j + 1}: empty pinyin, bad num or bad id`);
    rows.push(r);
  }
  if (problems.length) throw new ListError('HSK TSV', problems);
  return { meta, rows };
}

/** A small TSV with a fixed header (overrides.tsv, aliases.tsv): '#' and empty lines skipped. → { line, ...fields }[] */
export function readTable(text, header, file = '') {
  const l = lines(text);
  let i = 0;
  while (i < l.length && (l[i].startsWith('#') || !l[i].trim())) i++;
  if (i >= l.length) return [];
  if (l[i] !== header.join('\t')) throw new Error(`${file}: header is "${l[i]}", expected "${header.join('\\t')}"`);
  const out = [];
  for (let j = i + 1; j < l.length; j++) {
    if (!l[j].trim() || l[j].startsWith('#')) continue;
    const c = l[j].split('\t').map((x) => x.trim());
    if (c.length !== header.length || c.some((x) => !x)) throw new Error(`${file}:${j + 1}: expected ${header.length} non-empty columns (${header.join(', ')})`);
    out.push({ line: j + 1, ...Object.fromEntries(header.map((h, k) => [h, c[k]])) });
  }
  return out;
}

/** aliases.tsv rows → Map old → final new id (chains resolved). Throws on a cycle, a repeated old id or a reused id. */
export function resolveAliases(list, ids, file = 'aliases.tsv') {
  const direct = new Map();
  for (const a of list) {
    if (direct.has(a.old)) throw new Error(`${file}:${a.line}: ${a.old} is listed twice`);
    if (ids.has(a.old)) throw new Error(`${file}:${a.line}: ${a.old} is a current id; ids are never reused`);
    direct.set(a.old, a.new);
  }
  const out = new Map();
  for (const [old] of direct) {
    let cur = old;
    const seen = new Set([old]);
    while (direct.has(cur)) {
      cur = direct.get(cur);
      if (seen.has(cur)) throw new Error(`${file}: alias cycle through ${old}`);
      seen.add(cur);
    }
    if (!ids.has(cur)) throw new Error(`${file}: ${old} leads to ${cur}, which is not an id of the list`);
    out.set(old, cur);
  }
  return out;
}

// ---------- readings and glosses (D11) ----------

/** "yi1 dian3 r5" → [{ s, t }], tokens that are not a numbered syllable (CEDICT ',' or '·') dropped. */
export function numTokens(num) {
  const out = [];
  for (const t of num.trim().toLowerCase().replace(/u:/g, 'v').split(/\s+/)) {
    const m = /^([a-zv]+)([1-5])$/.exec(t);
    if (m) out.push({ s: m[1], t: Number(m[2]) });
  }
  return out;
}

/** r5 joined to the syllable before it (dian3 r5 → dianr3); `ch` follows along when given. */
function joinErhua(toks) {
  const out = [];
  for (const x of toks) {
    const prev = out[out.length - 1];
    if (x.s === 'r' && prev && x.t === 5) out[out.length - 1] = { ...prev, s: prev.s + 'r', ch: prev.ch !== undefined ? prev.ch + (x.ch ?? '') : undefined };
    else out.push({ ...x });
  }
  return out;
}

/** 一 and 不 are printed with the tone they take in the phrase (yìdiǎnr, bú kèqi); CEDICT keeps the citation tone. */
const sandhiOk = (ch, a, b) => (ch?.startsWith('一') && [1, 2, 4].includes(a) && [1, 2, 4].includes(b)) || (ch?.startsWith('不') && [2, 4].includes(a) && [2, 4].includes(b));

function same(a, b, { sandhi = false, neutral = false } = {}) {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    if (x.s !== y.s) return false;
    if (x.t === y.t) return true;
    if (sandhi && sandhiOk(x.ch, x.t, y.t)) return true;
    return neutral && (x.t === 5 || y.t === 5);
  });
}

export const READING_CLASSES = ['exact', 'sandhi', 'erhua', 'neutral', 'tone', 'missing'];
export const GOOD_CLASSES = new Set(['exact', 'sandhi', 'erhua', 'neutral']);

/**
 * How a row's reading (`num`, numbered, one syllable per character of `word`) compares with one dictionary reading:
 * exact; sandhi (一/不 tone changes undone); erhua (r joined or split); neutral (only tone 5 differs); tone (same
 * letters only); missing.
 */
export function readingClass(num, reading, word = '') {
  const w = chars(word);
  const a = numTokens(num).map((x, i) => ({ ...x, ch: w[i] }));
  const b = numTokens(reading);
  if (!a.length || !b.length) return 'missing';
  if (same(a, b)) return 'exact';
  if (same(a, b, { sandhi: true })) return 'sandhi';
  const ja = joinErhua(a);
  const jb = joinErhua(b);
  if (same(ja, jb, { sandhi: true })) return 'erhua';
  if (same(ja, jb, { sandhi: true, neutral: true })) return 'neutral';
  if (ja.map((x) => x.s).join('') === jb.map((x) => x.s).join('')) return 'tone';
  return 'missing';
}

/** Best class of `num` over `readings`, and the index of the first reading with it (-1 when missing). */
export function bestReading(num, readings, word = '') {
  let best = 'missing';
  let at = -1;
  readings.forEach((r, i) => {
    const c = readingClass(num, r, word);
    if (READING_CLASSES.indexOf(c) < READING_CLASSES.indexOf(best)) (best = c), (at = i);
  });
  return { cls: best, i: at };
}

const short = (senses) => shortDef(senses.split('/'), 3, 48) || undefined;

/**
 * D11. Which dictionary reading gives a row its meanings, and the meanings.
 * - e: CC-CEDICT readings of the word ([pinyin, senses '/', cl?][] from the dict/w shard), f: CFDICT ([pinyin, senses]).
 * - Reading: the first match of exact, sandhi, erhua or neutral; else the override `reading`; else the single reading
 *   with the same letters (flagged); else none.
 * - en: the written definition when the word has one syllabus row (`single`), else CEDICT shortDef for that reading.
 * - fa: CFDICT for the same reading (else the CFDICT reading that matches the row); fr: the written French definition.
 * - Overrides en/fa apply last.
 * Returns { cls, reading, how: 'match'|'override'|'letters'|'none', flagged, en?, fr?, fa?, src, problems: string[] }.
 */
export function pickGloss({ word, num, e = [], f = [], written, single = false, override = {} }) {
  const problems = [];
  const readings = e.map((x) => x[0]);
  const { cls, i } = bestReading(num, readings, word);
  let at = GOOD_CLASSES.has(cls) ? i : -1;
  let how = at >= 0 ? 'match' : 'none';
  let flagged = false;
  if (at < 0 && override.reading) {
    at = readings.indexOf(override.reading.trim().toLowerCase());
    if (at >= 0) how = 'override';
    else problems.push(`override reading "${override.reading}" is not a CC-CEDICT reading of ${word} (${readings.join(' | ') || 'none'})`);
  }
  if (at < 0 && cls === 'tone') {
    const letters = (r) => joinErhua(numTokens(r)).map((x) => x.s).join('');
    const want = letters(num);
    const same = readings.map((r, k) => [r, k]).filter(([r]) => letters(r) === want);
    if (same.length === 1) (at = same[0][1]), (how = 'letters'), (flagged = true);
  }
  const reading = at >= 0 ? readings[at] : '';
  const out = { cls, reading, how, flagged, problems, src: {} };
  if (single && written?.en) (out.en = written.en), (out.src.en = 'written');
  else if (reading) {
    const en = short(e[at][1]);
    if (en) (out.en = en), (out.src.en = 'cedict');
  }
  if (single && written?.fr) out.fr = written.fr;
  let fr = reading ? f.filter((x) => x[0] === reading) : [];
  if (!fr.length) {
    const b = bestReading(num, f.map((x) => x[0]), word);
    if (GOOD_CLASSES.has(b.cls)) fr = f.filter((x) => x[0] === f[b.i][0]);
  }
  if (fr.length) {
    const fa = short(fr.map((x) => x[1]).join('/'));
    if (fa) (out.fa = fa), (out.src.fa = 'cfdict');
  }
  if (override.en) (out.en = override.en), (out.src.en = 'override');
  if (override.fa) (out.fa = override.fa), (out.src.fa = 'override');
  return out;
}
