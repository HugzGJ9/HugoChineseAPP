// Builds public/hsk/v1/ (index.json, 7 level files, LICENSE.txt) from the committed data/hsk/hsk30-2025.tsv, with a
// report in HSK_REPORT_DIR (default hsk-report/). Plan .claude/plans/2026-12-02-hsk30-lists.md, D1/D2/D11, WP1.
// Runs after build-lexicon and build-defs: meanings come from the dict/w shards (CC-CEDICT `e`, CFDICT `f`) and
// data/defs; nothing is downloaded. Without shards it warns and keeps the written definitions only (local builds).
// The printed pinyin is never changed: CC-CEDICT only chooses which reading gives the meaning (pickGloss), and every
// row that is not an exact match is listed in the report. Overrides (data/hsk/overrides.tsv) change glosses only.
// Hard failures: level counts or total, duplicate ids, a malformed TSV, an override with an unknown n or field, bad
// aliases. With CI set: en coverage below 95% or more than 2.5 MB in total.
// Level files carry no build date, so a file changes only when its content does (the service worker re-downloads less).
// Examples (plan .claude/plans/2026-12-04-hsk-examples.md, WP1): two sentences per word in x/<level>_<c>.json, written
// rows (data/hsk/examples/*.tsv, a bad row is a hard failure) first, then Tatoeba picks from the shards' `x`/`xr`;
// rows still short go to hsk-report/examples-gaps.tsv. Coverage never fails a build; with CI set, x/ above 9 MB does.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseDefs } from './build-defs.mjs';
import { shardName, shardOf } from './lexicon-lib.mjs';
import { LEVEL_COUNTS, LEVELS, OVERRIDE_FIELDS, READING_CLASSES, pickGloss, readTable, readTsv, resolveAliases } from './hsk/hsk-lib.mjs';
import { CHUNK, PER_WORD, checkExamples, chunkFile, hskLexicon, pickPinyin, pickTatoeba } from './hsk/examples-lib.mjs';
import { parsePinyin, toNumbered } from '../src/lib/pinyin.ts';

export const LEVEL_FILE = (level) => `${level}.json`;
const WARN_TOTAL = 1.6e6;
const WARN_FILE = 750e3;
const CI_MAX_TOTAL = 2.5e6;
const CI_MIN_EN = 0.95;
export const EXAMPLES_DIR = 'x';
const WARN_X_TOTAL = 6e6;
const WARN_X_FILE = 150e3;
const CI_MAX_X_TOTAL = 9e6;
export const GAP_COLUMNS = ['n', 'level', 'id', 'word', 'pinyin', 'pos', 'en', 'fr', 'need', 'have', 'why'];
export const WHY = ['nolexicon', 'none', 'reading', 'homograph', 'filtered'];

/**
 * dict/w shards → { state: 'ok' | 'sample' | 'missing', get(word) → { e: [], f: [], x?, xr?, sentence(i) } }.
 * x / xr index the shard's sentences; sentence(i) → [id, zh, en, fr] (undefined when out of range).
 */
export function openLexicon(dir) {
  const idx = join(dir, 'index.json');
  const none = () => undefined;
  if (!existsSync(idx)) return { state: 'missing', get: () => ({ e: [], f: [], sentence: none }) };
  const index = JSON.parse(readFileSync(idx, 'utf8'));
  const cache = new Map();
  return {
    state: index.sample ? 'sample' : 'ok',
    get(word) {
      const name = `${shardName(shardOf(word))}.json`;
      if (!cache.has(name)) {
        const j = existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : {};
        cache.set(name, { w: j.w ?? {}, s: j.s ?? [] });
      }
      const shard = cache.get(name);
      const w = shard.w[word];
      const out = { e: w?.e ?? [], f: w?.f ?? [], sentence: (i) => shard.s[i] };
      if (w?.x) out.x = w.x;
      if (w?.xr) out.xr = w.xr;
      return out;
    },
  };
}

/** Written rows: every *.tsv of dir but skip.tsv → [{ name, text }]; skip.tsv → { ids: Set<number>, problems }. */
function readExamples(dir) {
  if (!existsSync(dir)) return { files: [], skip: new Set(), problems: [] };
  const names = readdirSync(dir).filter((x) => x.endsWith('.tsv')).sort();
  const files = names.filter((x) => x !== 'skip.tsv').map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
  const skip = new Set();
  const problems = [];
  if (names.includes('skip.tsv')) {
    try {
      for (const r of readTable(readFileSync(join(dir, 'skip.tsv'), 'utf8'), ['t', 'reason'], 'skip.tsv')) {
        if (/^\d+$/.test(r.t)) skip.add(Number(r.t));
        else problems.push(`skip.tsv:${r.line}: "${r.t}" is not a Tatoeba sentence id`);
      }
    } catch (err) {
      problems.push(err.message);
    }
  }
  return { files, skip, problems };
}

const clean = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ');

function readDefs(dir) {
  const all = new Map();
  if (!existsSync(dir)) return all;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.tsv')).sort()) {
    for (const [w, e] of parseDefs(readFileSync(join(dir, f), 'utf8'), f)) all.set(w, e);
  }
  return all;
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

/**
 * The whole build, returning what it would write. Throws on hard failures (before anything is written).
 * Options: dataDir, defsDir, dictDir, examplesDir (default <dataDir>/examples), pinyin (pinyin-pro's function, or null:
 * picks get no `p`), counts (tests), ci, built (YYYY-MM-DD).
 */
export function buildHsk({ dataDir = 'data/hsk', defsDir = 'data/defs', dictDir = 'public/dict/w', examplesDir = join(dataDir, 'examples'), pinyin = null, counts = LEVEL_COUNTS, ci = false, built = new Date().toISOString().slice(0, 10) } = {}) {
  const fail = [];
  const warn = [];
  const { meta, rows } = readTsv(readFileSync(join(dataDir, 'hsk30-2025.tsv'), 'utf8'));
  for (const k of ['list', 'name', 'source-url', 'licence', 'attribution']) if (!meta[k]) fail.push(`hsk30-2025.tsv: no "# ${k}:" line`);

  // counts, ids
  const perLevel = Object.fromEntries(LEVELS.map((l) => [l, rows.filter((r) => r.level === l).length]));
  const want = LEVELS.reduce((s, l) => s + (counts[l] ?? 0), 0);
  for (const l of LEVELS) if (perLevel[l] !== (counts[l] ?? 0)) fail.push(`level ${l}: ${perLevel[l]} rows, expected ${counts[l] ?? 0}`);
  if (rows.length !== want) fail.push(`${rows.length} rows, expected ${want}`);
  const ids = new Set();
  for (const r of rows) {
    if (ids.has(r.id)) fail.push(`duplicate id ${r.id} (row ${r.n})`);
    ids.add(r.id);
  }

  // overrides and aliases
  const byN = new Map(rows.map((r) => [r.n, r]));
  const overrides = new Map();
  const ovList = existsSync(join(dataDir, 'overrides.tsv')) ? readTable(readFileSync(join(dataDir, 'overrides.tsv'), 'utf8'), ['n', 'field', 'value', 'reason'], 'overrides.tsv') : [];
  for (const o of ovList) {
    const n = Number(o.n);
    if (!byN.has(n)) fail.push(`overrides.tsv:${o.line}: unknown n ${o.n}`);
    if (!OVERRIDE_FIELDS.includes(o.field)) fail.push(`overrides.tsv:${o.line}: unknown field "${o.field}" (${OVERRIDE_FIELDS.join(', ')})`);
    let m = overrides.get(n);
    if (!m) overrides.set(n, (m = {}));
    if (m[o.field] !== undefined) fail.push(`overrides.tsv:${o.line}: second ${o.field} override for n ${n}`);
    m[o.field] = o.value;
  }
  let aliases = new Map();
  try {
    const list = existsSync(join(dataDir, 'aliases.tsv')) ? readTable(readFileSync(join(dataDir, 'aliases.tsv'), 'utf8'), ['old', 'new', 'reason'], 'aliases.tsv') : [];
    aliases = resolveAliases(list, ids);
  } catch (err) {
    fail.push(err.message);
  }

  // written example rows (D7): any problem is a hard failure
  const hlex = hskLexicon(rows);
  const ex = readExamples(examplesDir);
  fail.push(...ex.problems);
  const written = checkExamples(ex.files, { rows, aliases, lex: hlex });
  fail.push(...written.problems);
  if (fail.length) throw new Error(`HSK build failed:\n  ${fail.join('\n  ')}`);
  for (const w of written.warnings) warn.push(w);

  // glosses
  const lex = openLexicon(dictDir);
  if (lex.state === 'missing') warn.push(`no lexicon shards in ${dictDir}: written definitions only`);
  if (lex.state === 'sample') warn.push(`${dictDir} holds SAMPLE data: meanings are not real`);
  const defs = readDefs(defsDir);
  const perWord = new Map();
  for (const r of rows) perWord.set(r.word, (perWord.get(r.word) ?? 0) + 1);
  const classes = Object.fromEntries(READING_CLASSES.map((c) => [c, 0]));
  const how = { match: 0, override: 0, letters: 0, none: 0 };
  const cover = { en: 0, enWritten: 0, enCedict: 0, enOverride: 0, fr: 0, fa: 0 };
  const usedOverrides = [];
  const noEn = [];
  const reportRows = [];
  const levels = Object.fromEntries(LEVELS.map((l) => [l, []]));
  const exByLevel = Object.fromEntries(LEVELS.map((l) => [l, []])); // [id, sentences] in syllabus order
  const exStats = Object.fromEntries(LEVELS.map((l) => [l, { two: 0, one: 0, zero: 0, written: 0, tatoeba: 0, need: 0 }]));
  const whyCounts = Object.fromEntries(WHY.map((w) => [w, 0]));
  const skipUsed = new Set();
  const gaps = [];
  const shards = lex.state !== 'missing';
  for (const r of rows) {
    const entry = lex.get(r.word);
    const { e, f } = entry;
    const ov = overrides.get(r.n) ?? {};
    const g = pickGloss({ word: r.word, num: r.num, e, f, written: defs.get(r.word), single: perWord.get(r.word) === 1, override: ov });
    for (const p of g.problems) warn.push(`row ${r.n} ${r.word}: ${p}`);
    if (Object.keys(ov).length) usedOverrides.push(`${r.n} ${r.word}: ${Object.keys(ov).join(', ')}${ov.reading ? ` (${g.how === 'override' ? 'reading used' : 'reading not used: ' + g.how})` : ''}`);
    classes[g.cls]++;
    how[g.how]++;
    if (g.en) cover.en++;
    if (g.src.en === 'written') cover.enWritten++;
    if (g.src.en === 'cedict') cover.enCedict++;
    if (g.src.en === 'override') cover.enOverride++;
    if (g.fr) cover.fr++;
    if (g.fa && !g.fr) cover.fa++;
    if (!g.en) noEn.push(r);
    const w = { n: r.n, i: r.id, w: r.word, p: r.pinyin, q: r.num };
    if (r.alt.length) w.pa = r.alt.map((a) => toNumbered(parsePinyin(a).syls, ' '));
    if (r.pos) w.pos = r.pos;
    if (r.also.length) w.also = r.also;
    if (g.en) w.en = g.en;
    if (g.fr) w.fr = g.fr;
    if (g.fa && !g.fr) w.fa = g.fa; // the app shows fa (note.frAuto) only when there is no written fr
    levels[r.level].push(w);
    if (g.cls !== 'exact' || r.xc || g.how !== 'match') {
      reportRows.push([r.n, r.level, r.word, r.hom, r.pinyin, r.num, g.cls, g.how, g.reading, e.map((x) => x[0]).join(' | '), r.xc, g.en ?? '']);
    }

    // examples (D5): written rows always count, Tatoeba fills the slots left; shown Tatoeba first
    const mine = (written.byId.get(r.id) ?? []).slice(0, PER_WORD);
    const need = PER_WORD - mine.length;
    let picked = { picks: [], skipped: [] };
    if (shards && need > 0) {
      picked = pickTatoeba({ row: r, entry, sentence: entry.sentence, reading: g.reading, lex: hlex, skip: ex.skip, need, written: mine.map((x) => x.zh) });
    }
    for (const t of picked.skipped) skipUsed.add(t);
    const list = [];
    for (const x of picked.picks) {
      const s = { z: x.zh };
      const p = pickPinyin({ zh: x.zh, row: r, lex: hlex, pinyin });
      if (p) s.p = p;
      Object.assign(s, { e: x.en, f: x.fr, t: x.t });
      list.push(s);
    }
    for (const x of mine) list.push({ z: x.zh, p: x.pinyin, e: x.en, f: x.fr });
    const st = exStats[r.level];
    st[list.length >= PER_WORD ? 'two' : list.length === 1 ? 'one' : 'zero']++;
    st.written += mine.length;
    st.tatoeba += picked.picks.length;
    st.need += Math.max(0, PER_WORD - list.length);
    if (list.length) exByLevel[r.level].push([r.id, list]);
    if (list.length < PER_WORD) {
      const why = lex.state === 'ok' ? picked.why ?? 'none' : 'nolexicon';
      whyCounts[why]++;
      gaps.push([r.n, r.level, r.id, r.word, r.pinyin, r.pos, g.en ?? '', g.fr ?? g.fa ?? '', PER_WORD - list.length, list.map((x) => x.z).join(' | '), why].map(clean));
    }
  }

  // files
  const files = new Map();
  for (const l of LEVELS) files.set(LEVEL_FILE(l), JSON.stringify({ v: 1, level: l, w: levels[l] }));
  const sizes = [...files].map(([name, json]) => [name, Buffer.byteLength(json), gzipSync(json).length]);
  // example files (D1): every chunk of every level, keys in syllabus order, no build date
  const xFiles = new Map();
  for (const l of LEVELS) {
    const k = new Map(levels[l].map((w, i) => [w.i, i + 1]));
    const chunks = Array.from({ length: Math.ceil(levels[l].length / CHUNK) }, () => ({}));
    for (const [id, list] of exByLevel[l]) chunks[Math.floor((k.get(id) - 1) / CHUNK)][id] = list;
    chunks.forEach((w, c) => {
      const name = `${EXAMPLES_DIR}/${chunkFile(l, c * CHUNK + 1)}`;
      xFiles.set(name, JSON.stringify({ v: 1, level: l, c, w }));
    });
  }
  const xSizes = [...xFiles].map(([name, json]) => [name, Buffer.byteLength(json), gzipSync(json).length]);
  const xBytes = xSizes.reduce((s, x) => s + x[1], 0);
  const xGzip = xSizes.reduce((s, x) => s + x[2], 0);
  const xBig = xSizes.reduce((a, b) => (b[1] > (a?.[1] ?? -1) ? b : a), null);
  for (const [name, bytes] of xSizes) if (bytes > WARN_X_FILE) warn.push(`${name} is ${kb(bytes)} (above ${kb(WARN_X_FILE)})`);
  if (xBytes > WARN_X_TOTAL) warn.push(`example files total ${kb(xBytes)} (above ${kb(WARN_X_TOTAL)})`);
  const totalBytes = sizes.reduce((s, x) => s + x[1], 0);
  const totalGzip = sizes.reduce((s, x) => s + x[2], 0);
  for (const [name, bytes] of sizes) if (bytes > WARN_FILE) warn.push(`${name} is ${kb(bytes)} (above ${kb(WARN_FILE)})`);
  if (totalBytes > WARN_TOTAL) warn.push(`level files total ${kb(totalBytes)} (above ${kb(WARN_TOTAL)})`);
  const index = {
    v: 1,
    list: meta.list,
    built,
    total: rows.length,
    levels: LEVELS.map((l) => ({ level: l, file: LEVEL_FILE(l), count: levels[l].length })),
    aliases: Object.fromEntries([...aliases].sort()),
    source: { name: meta.name, url: meta['source-url'], licence: meta.licence, attribution: meta.attribution },
    x: { dir: EXAMPLES_DIR, chunk: CHUNK, ...(lex.state === 'sample' ? { sample: true } : {}) },
  };
  files.set('index.json', JSON.stringify(index));
  for (const [name, json] of xFiles) files.set(name, json);

  // report
  const xcRows = rows.filter((r) => r.xc);
  const cedictOf = (r) => lex.get(r.word).e.map((x) => x[0]).join(' | ') || '—';
  const tone = reportRows.filter((x) => x[6] === 'tone');
  const s = [];
  s.push(`HSK build ${built}: ${meta.list}, ${rows.length} rows (${LEVELS.map((l) => `${l}: ${perLevel[l]}`).join(', ')})`);
  s.push(`Lexicon: ${lex.state}${lex.state === 'ok' ? '' : ' (meanings incomplete)'}; written definitions for ${defs.size} words`);
  s.push(`Coverage: en ${pct(cover.en, rows.length)} (${cover.enWritten} written, ${cover.enCedict} CC-CEDICT, ${cover.enOverride} override), fr ${pct(cover.fr, rows.length)} written, fa ${pct(cover.fa, rows.length)} CFDICT (rows without fr)`);
  const exTotal = Object.values(exStats).reduce((a, x) => ({ need: a.need + x.need, written: a.written + x.written, tatoeba: a.tatoeba + x.tatoeba }), { need: 0, written: 0, tatoeba: 0 });
  s.push(`Examples${lex.state === 'sample' ? ' (SAMPLE)' : ''}: ${exTotal.tatoeba} Tatoeba + ${exTotal.written} written sentences; ${exTotal.need} still needed (examples-gaps.tsv, ${gaps.length} rows); lexicon ${lex.state}, pinyin-pro ${pinyin ? 'yes' : 'no (no p on picks)'}`);
  for (const l of LEVELS) {
    const x = exStats[l];
    if (!perLevel[l]) continue;
    s.push(`  [${l}] words with 2: ${x.two}, 1: ${x.one}, 0: ${x.zero}; written ${x.written}, Tatoeba ${x.tatoeba}; needed ${x.need}`);
  }
  s.push(`  Short because: ${WHY.map((w) => `${w} ${whyCounts[w]}`).join(', ')}`);
  s.push(`  skip.tsv: ${ex.skip.size} id(s), used: ${skipUsed.size ? [...skipUsed].sort((a, b) => a - b).join(' ') : 'none'}`);
  const perFile = new Map();
  for (const list of written.byId.values()) for (const x of list) perFile.set(x.file, (perFile.get(x.file) ?? 0) + 1);
  s.push(`  Written files: ${ex.files.length ? ex.files.map((f) => `${f.name} ${perFile.get(f.name) ?? 0}`).join(', ') : 'none'}`);
  s.push(`  x/: ${xFiles.size} files, ${kb(xBytes)} raw, ${kb(xGzip)} gzip${xBig ? `; biggest ${xBig[0]} ${kb(xBig[1])}` : ''}`);
  s.push(`Reading vs CC-CEDICT: ${READING_CLASSES.map((c) => `${c} ${classes[c]}`).join(', ')}`);
  s.push(`Gloss reading: match ${how.match}, override ${how.override}, same letters (flagged) ${how.letters}, none ${how.none}`);
  s.push(`Cross-check differences (xc): ${xcRows.length}`);
  for (const r of xcRows) s.push(`  ${r.n} [${r.level}] ${r.word}${r.hom}: ${r.pinyin} | cross-check ${r.xc} | CC-CEDICT ${cedictOf(r)}`);
  s.push(`Tone differences vs CC-CEDICT (same letters, other tones; printed pinyin kept): ${tone.length}`);
  for (const x of tone) s.push(`  ${x[0]} [${x[1]}] ${x[2]}${x[3]}: ${x[4]} (${x[5]}) | CC-CEDICT ${x[9]}${x[7] === 'letters' ? ` → meaning from ${x[8]} (flagged)` : ' → no meaning'}`);
  const list = (title, cls, cap) => {
    const l = reportRows.filter((x) => x[6] === cls);
    s.push(`${title}: ${l.length}${l.length > cap ? ` (first ${cap}; all in rows.tsv)` : ''}`);
    for (const x of l.slice(0, cap)) s.push(`  ${x[0]} [${x[1]}] ${x[2]}${x[3]}: ${x[4]} (${x[5]}) | CC-CEDICT ${x[9] || '—'}`);
  };
  list('Neutral-tone differences vs CC-CEDICT (printed pinyin kept, meaning from that reading)', 'neutral', 200);
  list('Not in CC-CEDICT with these letters (no CC-CEDICT meaning)', 'missing', 50);
  s.push(`Sandhi (一/不 printed with the tone they take) ${classes.sandhi}, erhua ${classes.erhua}: rows.tsv`);
  s.push(`No English meaning: ${noEn.length}${noEn.length > 100 ? ' (first 100)' : ''}`);
  for (const r of noEn.slice(0, 100)) s.push(`  ${r.n} [${r.level}] ${r.word}${r.hom}: ${r.pinyin}`);
  s.push(`Overrides: ${ovList.length} line(s)`);
  for (const o of usedOverrides) s.push(`  ${o}`);
  s.push(`Aliases: ${aliases.size}`);
  s.push(`Files: ${sizes.map(([n, b]) => `${n} ${kb(b)}`).join(', ')}; total ${kb(totalBytes)} raw, ${kb(totalGzip)} gzip (per file)`);
  if (warn.length) {
    s.push(`Warnings: ${warn.length}`);
    for (const w of warn) s.push(`  ${w}`);
  }
  s.push(`Every row that is not an exact match, has an xc or no matched gloss reading: rows.tsv (${reportRows.length})`);
  const rowsTsv =
    ['n', 'level', 'word', 'hom', 'pinyin', 'num', 'class', 'how', 'gloss_reading', 'cedict_readings', 'xc', 'en'].join('\t') +
    '\n' +
    reportRows.map((x) => x.join('\t')).join('\n') +
    (reportRows.length ? '\n' : '');

  const ciFail = [];
  if (ci && rows.length && cover.en / rows.length < CI_MIN_EN) ciFail.push(`en coverage ${pct(cover.en, rows.length)} is below ${CI_MIN_EN * 100}%`);
  if (ci && totalBytes > CI_MAX_TOTAL) ciFail.push(`level files total ${kb(totalBytes)}, above ${kb(CI_MAX_TOTAL)}`);
  if (ci && xBytes > CI_MAX_X_TOTAL) ciFail.push(`example files total ${kb(xBytes)}, above ${kb(CI_MAX_X_TOTAL)}`);
  const gapsTsv = GAP_COLUMNS.join('\t') + '\n' + gaps.map((x) => x.join('\t') + '\n').join('');
  const examples = { perLevel: exStats, why: whyCounts, skipUsed: [...skipUsed], xBytes, xGzip, gaps: gaps.length };
  return { files, index, summary: s.join('\n') + '\n', rowsTsv, gapsTsv, ciFail, warn, stats: { classes, how, cover, totalBytes, totalGzip, examples } };
}

/** Writes outDir atomically (staged then renamed) and the report. */
export function writeHsk(out, { dataDir = 'data/hsk', outDir = 'public/hsk/v1', reportDir = 'hsk-report' } = {}) {
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(join(reportDir, 'summary.txt'), out.summary);
  writeFileSync(join(reportDir, 'rows.tsv'), out.rowsTsv);
  if (out.gapsTsv !== undefined) writeFileSync(join(reportDir, 'examples-gaps.tsv'), out.gapsTsv);
  if (out.ciFail.length) return;
  const next = `${outDir}.next`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(join(next, EXAMPLES_DIR), { recursive: true });
  for (const [name, text] of out.files) writeFileSync(join(next, name), text);
  copyFileSync(join(dataDir, 'LICENSE'), join(next, 'LICENSE.txt'));
  rmSync(outDir, { recursive: true, force: true });
  renameSync(next, outDir);
}

if (process.argv[1] && process.argv[1].endsWith('build-hsk.mjs')) {
  try {
    const { pinyin } = await import('pinyin-pro').catch(() => ({ pinyin: null }));
    const out = buildHsk({ ci: !!process.env.CI, pinyin });
    writeHsk(out, { reportDir: process.env.HSK_REPORT_DIR || 'hsk-report' });
    process.stdout.write(out.summary.split('\n').slice(0, 60).join('\n') + '\n');
    if (out.ciFail.length) {
      console.error(`HSK: ${out.ciFail.join('; ')}`);
      process.exit(1);
    }
    for (const w of out.warn.slice(0, 5)) console.warn(`HSK: ${w}`);
    console.log(`HSK: wrote ${out.files.size} files to public/hsk/v1 (${out.index.levels.map((l) => `${l.level}: ${l.count}`).join(', ')}).`);
  } catch (err) {
    console.error(`HSK: ${err.message}`);
    process.exit(1);
  }
}
