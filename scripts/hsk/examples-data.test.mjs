// Data test (plan .claude/plans/2026-12-04-hsk-examples.md, D7): every committed data/hsk/examples/*.tsv passes the
// checks build-hsk applies, against the committed HSK list. Also the README's sample rows and skip.tsv.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readTable, readTsv, resolveAliases } from './hsk-lib.mjs';
import { checkExamples, hskLexicon } from './examples-lib.mjs';

const DATA = 'data/hsk';
const DIR = join(DATA, 'examples');
const { rows } = readTsv(readFileSync(join(DATA, 'hsk30-2025.tsv'), 'utf8'));
const aliases = resolveAliases(readTable(readFileSync(join(DATA, 'aliases.tsv'), 'utf8'), ['old', 'new', 'reason'], 'aliases.tsv'), new Set(rows.map((r) => r.id)));
const lex = hskLexicon(rows);
const files = existsSync(DIR) ? readdirSync(DIR).filter((x) => x.endsWith('.tsv') && x !== 'skip.tsv').sort().map((name) => ({ name, text: readFileSync(join(DIR, name), 'utf8') })) : [];

describe('committed written examples', () => {
  it(`every file passes (${files.length} file(s))`, () => {
    const { problems } = checkExamples(files, { rows, aliases, lex });
    expect(problems).toEqual([]);
  });

  it('skip.tsv holds Tatoeba ids', () => {
    const text = existsSync(join(DIR, 'skip.tsv')) ? readFileSync(join(DIR, 'skip.tsv'), 'utf8') : 't\treason\n';
    for (const r of readTable(text, ['t', 'reason'], 'skip.tsv')) expect(r.t).toMatch(/^\d+$/);
  });

  it("the README's sample rows pass", () => {
    const readme = readFileSync(join(DIR, 'README.md'), 'utf8');
    const block = /```tsv\n([\s\S]*?)```/.exec(readme)?.[1];
    expect(block).toBeTruthy();
    const { byId, problems } = checkExamples([{ name: '1.tsv', text: block }], { rows, aliases, lex });
    expect(problems).toEqual([]);
    expect([...byId.values()].flat()).toHaveLength(4);
  });
});
