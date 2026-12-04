// Checks written example rows (plan .claude/plans/2026-12-04-hsk-examples.md, D7, WP1) with the rules build-hsk applies.
//   node scripts/hsk/check-examples.mjs [file.tsv …]   (no file: every data/hsk/examples/*.tsv, and skip.tsv)
// Prints each problem as `file:line id: message`, then written coverage per level, and exits 1 on any problem.
// When pinyin-pro is installed, it also warns (at most 50) where pinyin-pro reads a written row differently, ignoring
// the word itself, 一/不 tone changes, neutral tones and erhua: a hint to look again, never a failure.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { LEVELS, readTable, readTsv, resolveAliases } from './hsk-lib.mjs';
import { checkExamples, hskLexicon, pinyinDiffs, pinyinProblems } from './examples-lib.mjs';

const MAX_DIFFS = 50;

/** → { ok, lines } for files [{ name, text }]; pinyin: pinyin-pro's function or null. */
export function runCheck({ files, dataDir = 'data/hsk', pinyin = null, skipText = null }) {
  const { rows } = readTsv(readFileSync(join(dataDir, 'hsk30-2025.tsv'), 'utf8'));
  const ids = new Set(rows.map((r) => r.id));
  const aliasFile = join(dataDir, 'aliases.tsv');
  const aliases = existsSync(aliasFile) ? resolveAliases(readTable(readFileSync(aliasFile, 'utf8'), ['old', 'new', 'reason'], 'aliases.tsv'), ids) : new Map();
  const lex = hskLexicon(rows);
  const { byId, problems, warnings } = checkExamples(files, { rows, aliases, lex });
  if (skipText !== null) {
    try {
      for (const r of readTable(skipText, ['t', 'reason'], 'skip.tsv')) if (!/^\d+$/.test(r.t)) problems.push(`skip.tsv:${r.line}: "${r.t}" is not a Tatoeba sentence id`);
    } catch (err) {
      problems.push(err.message);
    }
  }
  const lines = [];
  lines.push(`Checked ${files.length} file(s): ${problems.length} problem(s)`);
  for (const p of problems) lines.push(`  ${p}`);
  if (warnings.length) lines.push(`Warnings: ${warnings.length}`, ...warnings.map((w) => `  ${w}`));
  const byRow = new Map(rows.map((r) => [r.id, r]));
  if (pinyin) {
    const diffs = [];
    for (const [id, list] of byId) {
      const row = byRow.get(id);
      for (const x of list) {
        const { syls } = pinyinProblems(x.pinyin, x.zh, { word: row.word, num: row.num });
        const theirs = pinyin(x.zh, { toneType: 'num', type: 'array', v: true, nonZh: 'removed' }).map((s) => String(s).replace(/0$/, '5'));
        const d = pinyinDiffs({ zh: x.zh, syls, theirs, row, lex });
        if (d.length) diffs.push(`${x.file}:${x.line} ${id}: ${d.map((y) => `${y.ch} ${y.written} (pinyin-pro ${y.theirs})`).join(', ')}`);
      }
    }
    lines.push(`pinyin-pro reads differently: ${diffs.length}${diffs.length > MAX_DIFFS ? ` (first ${MAX_DIFFS})` : ''}`);
    for (const d of diffs.slice(0, MAX_DIFFS)) lines.push(`  ${d}`);
  } else lines.push('pinyin-pro not installed: no reading hints');
  lines.push('Written coverage (ids with 1 row, with 2 rows):');
  for (const l of LEVELS) {
    let one = 0;
    let two = 0;
    for (const [id, list] of byId) if (byRow.get(id)?.level === l) list.length >= 2 ? two++ : one++;
    lines.push(`  [${l}] 1: ${one}, 2: ${two} (of ${rows.filter((r) => r.level === l).length} words)`);
  }
  return { ok: problems.length === 0, lines };
}

if (process.argv[1] && process.argv[1].endsWith('check-examples.mjs')) {
  const dir = 'data/hsk/examples';
  const args = process.argv.slice(2);
  const paths = args.length ? args : existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith('.tsv') && x !== 'skip.tsv').sort().map((x) => join(dir, x)) : [];
  const skipFile = join(dir, 'skip.tsv');
  const skipText = !args.length && existsSync(skipFile) ? readFileSync(skipFile, 'utf8') : null;
  const { pinyin } = await import('pinyin-pro').catch(() => ({ pinyin: null }));
  try {
    const files = paths.map((x) => ({ name: basename(x), text: readFileSync(x, 'utf8') }));
    const { ok, lines } = runCheck({ files, pinyin, skipText });
    console.log(lines.join('\n'));
    process.exit(ok ? 0 : 1);
  } catch (err) {
    console.error(`check-examples: ${err.message}`);
    process.exit(1);
  }
}
