import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHsk, writeHsk } from './build-hsk.mjs';
import { buildShards, parseCedict, parseCfdictTsv, shardName, shardOf } from './lexicon-lib.mjs';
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

  describe('examples', () => {
    // [id, zh, en, fr] Tatoeba sentences added to the shard of a word, with its x / xr lists (indices into those)
    function addSentences(word, list, { x, xr } = {}) {
      const file = p('w', `${shardName(shardOf(word))}.json`);
      const shard = JSON.parse(readFileSync(file, 'utf8'));
      const base = shard.s.length;
      shard.s.push(...list);
      if (x) shard.w[word].x = x.map((i) => base + i);
      if (xr) shard.w[word].xr = Object.fromEntries(Object.entries(xr).map(([r, l]) => [r, l.map((i) => base + i)]));
      writeFileSync(file, JSON.stringify(shard));
    }
    const WRITTEN = '# test batch\nid\tzh\tpinyin\ten\tfr\nv:地方|difang\t还一点儿地方。\thái yìdiǎnr dìfang.\tStill a little room.\tEncore un peu de place.\n';
    function setupExamples({ written = WRITTEN, skip = 't\treason\n101\tbad translation\n' } = {}) {
      setup();
      mkdirSync(p('data', 'examples'), { recursive: true });
      if (written !== null) writeFileSync(p('data', 'examples', '1.tsv'), written);
      writeFileSync(p('data', 'examples', 'skip.tsv'), skip);
      addSentences('还', [[90, '你还好吗？', 'Are you still OK?', 'Ça va toujours ?'], [91, '他还没来。', 'He has not come yet.', "Il n'est pas encore venu."], [92, '请还我书。', 'Please return my book.', 'Rends-moi mon livre.']], { x: [0, 1, 2], xr: { hai2: [0, 1] } });
      addSentences('地方', [[101, '这个地方很好。', 'This place is nice.', 'Cet endroit est bien.'], [102, '这是什么地方？', 'What place is this?', "Quel est cet endroit ?"]], { x: [0, 1] });
      addSentences('下载', [[201, '我在下载电影。', "I'm downloading a film.", 'Je télécharge un film.'], [202, '下载很慢。', 'The download is slow.', 'Le téléchargement est lent.'], [203, '你下载了吗？', 'Did you download it?', 'Tu as téléchargé ?']], { x: [0, 1, 2] });
    }
    const write = (out) => writeHsk(out, { dataDir: p('data'), outDir: p('out', 'v1'), reportDir: p('report') });
    const xfile = (name) => JSON.parse(readFileSync(p('out', 'v1', 'x', name), 'utf8'));

    it('writes x/ files, index.x, the gap list and the report lines', () => {
      setupExamples();
      const out = buildHsk(opts());
      write(out);
      expect(readdirSync(p('out', 'v1', 'x')).sort()).toEqual(['1_0.json', '2_0.json', '7-9_0.json']);
      expect(out.index.x).toEqual({ dir: 'x', chunk: 200 });
      expect(JSON.parse(readFileSync(p('out', 'v1', 'index.json'), 'utf8')).x).toEqual({ dir: 'x', chunk: 200 });
      const x1 = xfile('1_0.json');
      expect(Object.keys(x1.w)).toEqual(['v:还|hai', 'v:地方|difang']); // syllabus order, words without examples left out
      expect(x1).toMatchObject({ v: 1, level: '1', c: 0 });
      expect(JSON.stringify(x1)).not.toMatch(/2026/);
      // 还 has two readings: only xr[hai2]; no pinyin-pro → no p on picks
      expect(x1.w['v:还|hai']).toEqual([
        { z: '你还好吗？', e: 'Are you still OK?', f: 'Ça va toujours ?', t: 90 },
        { z: '他还没来。', e: 'He has not come yet.', f: "Il n'est pas encore venu.", t: 91 },
      ]);
      // one written row: Tatoeba fills one slot (101 is in skip.tsv), shown first
      expect(x1.w['v:地方|difang']).toEqual([
        { z: '这是什么地方？', e: 'What place is this?', f: 'Quel est cet endroit ?', t: 102 },
        { z: '还一点儿地方。', p: 'hái yìdiǎnr dìfang.', e: 'Still a little room.', f: 'Encore un peu de place.' },
      ]);
      expect(xfile('2_0.json').w['v:下载|xiazai'].map((s) => s.t)).toEqual([201, 202]);
      expect(xfile('7-9_0.json')).toEqual({ v: 1, level: '7-9', c: 0, w: {} });
      const gaps = readFileSync(p('report', 'examples-gaps.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
      expect(gaps[0]).toEqual(['n', 'level', 'id', 'word', 'pinyin', 'pos', 'en', 'fr', 'need', 'have', 'why']);
      expect(gaps.slice(1).map((g) => [g[0], g[2], g[8], g[10]])).toEqual([
        ['2', 'v:一点儿|yidianr', '2', 'none'],
        ['5', 'v:还|huan', '2', 'reading'],
        ['6', 'v:口哨儿|koushaor', '2', 'none'],
      ]);
      expect(gaps[1].slice(3, 8)).toEqual(['一点儿', 'yìdiǎnr', '数量', 'a bit; a little', '']);
      expect(gaps[2][7]).toBe('rendre'); // fr: the written definition, else CFDICT
      const summary = readFileSync(p('report', 'summary.txt'), 'utf8');
      const lines = summary.split('\n');
      const at = lines.findIndex((l) => l.startsWith('Coverage:'));
      expect(lines[at + 1]).toBe('Examples: 5 Tatoeba + 1 written sentences; 6 still needed (examples-gaps.tsv, 3 rows); lexicon ok, pinyin-pro no (no p on picks)');
      expect(summary).toMatch(/ {2}\[1\] words with 2: 2, 1: 0, 0: 1; written 1, Tatoeba 3; needed 2\n {2}\[2\] words with 2: 1, 1: 0, 0: 0; written 0, Tatoeba 2; needed 0\n {2}\[7-9\] words with 2: 0, 1: 0, 0: 2; written 0, Tatoeba 0; needed 4\n/);
      expect(summary).toMatch(/Short because: nolexicon 0, none 2, reading 1, homograph 0, filtered 0/);
      expect(summary).toMatch(/skip.tsv: 1 id\(s\), used: 101/);
      expect(summary).toMatch(/Written files: 1.tsv 1/);
      expect(summary).toMatch(/x\/: 3 files, [\d.]+ KB raw, [\d.]+ KB gzip; biggest x\/1_0.json/);
    });

    it('builds p for picks with pinyin-pro (the row reading wins)', () => {
      setupExamples();
      const READ = { 你: 'ni3', 还: 'huan2', 好: 'hao3', 吗: 'ma5', 他: 'ta1', 没: 'mei2', 来: 'lai2' };
      const pinyin = (zh) => [...zh].filter((c) => READ[c]).map((c) => READ[c]);
      const x1 = JSON.parse(buildHsk({ ...opts(), pinyin }).files.get('x/1_0.json'));
      expect(x1.w['v:还|hai'].map((s) => s.p)).toEqual(['nǐ háihǎo ma?', 'tā hái méi lái.'] /* the app's line format (Intl.Segmenter groups 还好) */);
    });

    it('an invalid written row throws, and nothing is written', () => {
      setupExamples({ written: 'id\tzh\tpinyin\ten\tfr\nv:地方|difang\t还一点儿地方。\thái yìdiǎnr dìfāng.\tStill a little room.\tEncore un peu de place.\n' });
      expect(() => buildHsk(opts())).toThrow(/1.tsv:2 v:地方\|difang: 地方 is read "di4 fang1"/);
      setupExamples({ skip: 't\treason\nabc\tx\n' });
      expect(() => buildHsk(opts())).toThrow(/skip.tsv:2: "abc" is not a Tatoeba sentence id/);
      expect(existsSync(p('out'))).toBe(false);
      expect(existsSync(p('report'))).toBe(false);
    });

    it('without shards: written rows only (nolexicon); with sample shards: x.sample', () => {
      setupExamples();
      rmSync(p('w'), { recursive: true });
      const out = buildHsk(opts());
      expect(JSON.parse(out.files.get('x/1_0.json')).w).toEqual({ 'v:地方|difang': [{ z: '还一点儿地方。', p: 'hái yìdiǎnr dìfang.', e: 'Still a little room.', f: 'Encore un peu de place.' }] });
      expect(out.index.x).toEqual({ dir: 'x', chunk: 200 });
      expect(out.gapsTsv.trim().split('\n').slice(1).map((l) => l.split('\t')[10])).toEqual(Array(6).fill('nolexicon'));
      expect(out.summary).toMatch(/Examples: 0 Tatoeba \+ 1 written sentences; 11 still needed .*lexicon missing/);

      setupExamples();
      const idx = JSON.parse(readFileSync(p('w', 'index.json'), 'utf8'));
      writeFileSync(p('w', 'index.json'), JSON.stringify({ ...idx, sample: true }));
      const sample = buildHsk(opts());
      expect(sample.index.x).toEqual({ dir: 'x', chunk: 200, sample: true });
      expect(JSON.parse(sample.files.get('x/2_0.json')).w['v:下载|xiazai']).toHaveLength(2); // picks still come from the fixtures
      expect(sample.gapsTsv).toMatch(/\tnolexicon\n/);
      expect(sample.gapsTsv).not.toMatch(/\t(none|reading)\n/);
      expect(sample.summary).toMatch(/Examples \(SAMPLE\):/);
    });

    it('the level files and the index are byte-identical to a build without examples', () => {
      setup();
      const before = buildHsk(opts());
      setupExamples();
      const after = buildHsk(opts());
      for (const l of ['1', '2', '3', '4', '5', '6', '7-9']) expect(after.files.get(`${l}.json`)).toBe(before.files.get(`${l}.json`));
      expect(after.index).toEqual(before.index); // index.x is there in both
    });
  });
});
