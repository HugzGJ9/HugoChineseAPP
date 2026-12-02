import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHsk, writeHsk } from './build-hsk.mjs';
import { buildShards, parseCedict, parseCfdictTsv } from './lexicon-lib.mjs';
import { normalize, parseUpstream, writeTsv } from './hsk/hsk-lib.mjs';

const COUNTS = { 1: 3, 2: 1, 3: 0, 4: 0, 5: 0, 6: 0, '7-9': 2 };
const META = { list: 'test-list', name: 'Test list', 'source-url': 'https://example.invalid/x', licence: 'MIT', attribution: 'Test attribution.' };
const UP = [
  ['1', '', '还', '还', 'hái', '副'],
  ['1', '7-9', '一点儿', '一点儿', 'yìdiǎnr', '数量'],
  ['1', '', '地方', '地方', 'dìfang', '名'],
  ['2', '', '下载', '下载', 'xiàzài', '动'],
  ['7-9', '', '还', '还', 'huán', '动'],
  ['7-9', '', '口哨儿', '口哨儿', 'kǒushàor', '名'],
];
const CEDICT = [
  '還 还 [hai2] /still/yet/',
  '還 还 [huan2] /to return (something)/to repay/',
  '一點兒 一点儿 [yi1 dian3 r5] /a bit/a little/',
  '地方 地方 [di4 fang1] /region/regional (away from the central administration)/',
  '下載 下载 [xia4 zai3] /to download/',
].join('\n');
const CFDICT = '还\thai2\tencore/toujours\n还\thuan2\trendre\n地方\tdi4 fang1\trégion\n';

let dir;
const p = (...x) => join(dir, ...x);
function setup({ overrides = '', aliases = '' } = {}) {
  const { rows } = normalize(parseUpstream(['index\tlevel\talso\tentry\tword\tpinyin\tpos', ...UP.map((r, i) => [i + 1, ...r].join('\t'))].join('\n'), { counts: COUNTS }));
  mkdirSync(p('data'), { recursive: true });
  writeFileSync(p('data', 'hsk30-2025.tsv'), writeTsv(rows, META));
  writeFileSync(p('data', 'LICENSE'), 'MIT test licence\n');
  writeFileSync(p('data', 'overrides.tsv'), 'n\tfield\tvalue\treason\n' + overrides);
  writeFileSync(p('data', 'aliases.tsv'), 'old\tnew\treason\n' + aliases);
  mkdirSync(p('defs'), { recursive: true });
  writeFileSync(p('defs', 'hsk4.tsv'), '地方\tplace (written)\t\tendroit\t\n还\tstill (written)\t\tencore\t\n');
  const { files, index } = buildShards({ cedict: parseCedict(CEDICT).entries, cfdict: parseCfdictTsv(CFDICT), built: '2026-01-01' });
  mkdirSync(p('w'), { recursive: true });
  for (const [n, j] of files) writeFileSync(p('w', n), j);
  writeFileSync(p('w', 'index.json'), JSON.stringify(index));
}
const opts = () => ({ dataDir: p('data'), defsDir: p('defs'), dictDir: p('w'), counts: COUNTS, built: '2026-12-02' });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hsk-build-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('build-hsk', () => {
  it('writes the index, the level files and LICENSE.txt', () => {
    setup();
    const out = buildHsk(opts());
    writeHsk(out, { dataDir: p('data'), outDir: p('out', 'v1'), reportDir: p('report') });
    const index = JSON.parse(readFileSync(p('out', 'v1', 'index.json'), 'utf8'));
    expect(index).toMatchObject({ v: 1, list: 'test-list', built: '2026-12-02', total: 6, aliases: {}, source: { name: 'Test list', url: 'https://example.invalid/x', licence: 'MIT', attribution: 'Test attribution.' } });
    expect(index.levels.map((l) => [l.level, l.file, l.count])).toEqual([['1', '1.json', 3], ['2', '2.json', 1], ['3', '3.json', 0], ['4', '4.json', 0], ['5', '5.json', 0], ['6', '6.json', 0], ['7-9', '7-9.json', 2]]);
    expect(readFileSync(p('out', 'v1', 'LICENSE.txt'), 'utf8')).toBe('MIT test licence\n');
    const l1 = JSON.parse(readFileSync(p('out', 'v1', '1.json'), 'utf8'));
    expect(l1.v).toBe(1);
    expect(l1.level).toBe('1');
    expect(JSON.stringify(l1)).not.toMatch(/2026/); // no build date in level files
    const [hai, ydr, difang] = l1.w;
    // 还 has two syllabus rows: no written definition; meaning per reading
    expect(hai).toEqual({ n: 1, i: 'v:还|hai', w: '还', p: 'hái', q: 'hai2', pos: '副', en: 'still; yet', fa: 'encore; toujours' });
    expect(ydr).toMatchObject({ n: 2, p: 'yìdiǎnr', q: 'yi4 dian3 r5', also: ['7-9'], en: 'a bit; a little' });
    // one syllabus row: written en and fr; no CFDICT fa next to a written fr
    expect(difang).toMatchObject({ w: '地方', p: 'dìfang', q: 'di4 fang5', en: 'place (written)', fr: 'endroit' });
    expect(difang.fa).toBeUndefined();
    const l79 = JSON.parse(readFileSync(p('out', 'v1', '7-9.json'), 'utf8')).w;
    expect(l79[0]).toMatchObject({ n: 5, i: 'v:还|huan', p: 'huán', en: 'to return (something); to repay', fa: 'rendre' });
    expect(l79[1].en).toBeUndefined();
  });

  it('reports every row that is not an exact match, with its class and readings', () => {
    setup();
    const out = buildHsk(opts());
    writeHsk(out, { dataDir: p('data'), outDir: p('out', 'v1'), reportDir: p('report') });
    const rows = readFileSync(p('report', 'rows.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
    expect(rows[0].slice(0, 8)).toEqual(['n', 'level', 'word', 'hom', 'pinyin', 'num', 'class', 'how']);
    const byN = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
    expect(Object.keys(byN).sort()).toEqual(['2', '3', '4', '6']);
    expect(byN[2][6]).toBe('sandhi');
    expect(byN[3][6]).toBe('neutral');
    expect(byN[4].slice(6, 10)).toEqual(['tone', 'letters', 'xia4 zai3', 'xia4 zai3']);
    expect(byN[6][6]).toBe('missing');
    const summary = readFileSync(p('report', 'summary.txt'), 'utf8');
    expect(summary).toMatch(/exact 2, sandhi 1, erhua 0, neutral 1, tone 1, missing 1/);
    expect(summary).toMatch(/4 \[2\] 下载: xiàzài \(xia4 zai4\) \| CC-CEDICT xia4 zai3 → meaning from xia4 zai3 \(flagged\)/);
    expect(summary).toMatch(/No English meaning: 1\n {2}6 \[7-9\] 口哨儿/);
  });

  it('applies overrides and aliases', () => {
    setup({ overrides: '6\ten\twhistle\tnot in CC-CEDICT\n1\tfa\tencore (override)\tshorter\n', aliases: 'v:还|hai~2\tv:还|hai\ttest\n' });
    const out = buildHsk(opts());
    const l1 = JSON.parse(out.files.get('1.json')).w;
    const l79 = JSON.parse(out.files.get('7-9.json')).w;
    expect(l79[1].en).toBe('whistle');
    expect(l1[0].fa).toBe('encore (override)');
    expect(out.index.aliases).toEqual({ 'v:还|hai~2': 'v:还|hai' });
    expect(out.summary).toMatch(/Overrides: 2 line\(s\)\n {2}1 还: fa\n {2}6 口哨儿: en/);
  });

  it('fails on an unknown override n or field, before writing anything', () => {
    setup({ overrides: '99\ten\tx\ty\n' });
    expect(() => buildHsk(opts())).toThrow(/unknown n 99/);
    setup({ overrides: '1\tpinyin\tx\ty\n' });
    expect(() => buildHsk(opts())).toThrow(/unknown field "pinyin"/);
    expect(existsSync(p('out'))).toBe(false);
  });

  it('fails on level counts, duplicate ids and bad aliases', () => {
    setup();
    expect(() => buildHsk({ ...opts(), counts: { ...COUNTS, 2: 2 } })).toThrow(/level 2: 1 rows, expected 2/);
    const tsv = readFileSync(p('data', 'hsk30-2025.tsv'), 'utf8');
    writeFileSync(p('data', 'hsk30-2025.tsv'), tsv.replace('v:还|huan', 'v:还|hai'));
    expect(() => buildHsk(opts())).toThrow(/duplicate id v:还\|hai/);
    setup({ aliases: 'v:还|hai\tv:还|huan\treuse\n' });
    expect(() => buildHsk(opts())).toThrow(/never reused/);
  });

  it('without shards: warns and keeps written definitions only; CI fails on low en coverage', () => {
    setup();
    rmSync(p('w'), { recursive: true });
    const out = buildHsk(opts());
    expect(out.warn[0]).toMatch(/no lexicon shards/);
    expect(JSON.parse(out.files.get('1.json')).w[2].en).toBe('place (written)');
    expect(out.ciFail).toEqual([]);
    const ci = buildHsk({ ...opts(), ci: true });
    expect(ci.ciFail[0]).toMatch(/en coverage 16.7% is below 95%/);
    writeHsk(ci, { dataDir: p('data'), outDir: p('out', 'v1'), reportDir: p('report') });
    expect(existsSync(p('report', 'summary.txt'))).toBe(true);
    expect(existsSync(p('out', 'v1'))).toBe(false);
  });
});
