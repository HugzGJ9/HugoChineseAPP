import { describe, expect, it } from 'vitest';
import {
  LEVEL_COUNTS,
  assignIds,
  bestReading,
  checkIdStability,
  crossCheck,
  hskId,
  normalize,
  parseCrossCheck,
  parseLevelName,
  parseUpstream,
  pickGloss,
  readTable,
  readTsv,
  readingClass,
  resolveAliases,
  syllablesOf,
  writeTsv,
} from './hsk-lib.mjs';

const SMALL = { 1: 2, 2: 1, 3: 0, 4: 0, 5: 0, 6: 0, '7-9': 1 };
const HEAD = 'index\tlevel\talso\tentry\tword\tpinyin\tpos';
const up = (rows, head = HEAD) => [head, ...rows.map((r, i) => [i + 1, ...r].join('\t'))].join('\n') + '\n';
const GOOD = [
  ['1', '', '爱', '爱', 'ài', '动'],
  ['1', '3', '谁', '谁', 'shéi/shuí', '代'],
  ['2', '', '本1', '本', 'běn', '量'],
  ['7-9', '', '一点儿', '一点儿', 'yìdiǎnr', ''],
];

describe('parseUpstream', () => {
  it('reads rows, homograph digits, alt readings and also levels', () => {
    const rows = parseUpstream(up(GOOD), { counts: SMALL });
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3, 4]);
    expect(rows[1]).toMatchObject({ word: '谁', readings: ['shéi', 'shuí'], also: ['3'], hom: '' });
    expect(rows[2]).toMatchObject({ entry: '本1', word: '本', hom: '1', level: '2' });
  });
  it('fails on a bad header', () => {
    expect(() => parseUpstream(up(GOOD, HEAD.replace('pos', 'cixing')), { counts: SMALL })).toThrow(/header/);
  });
  it('fails on a count off by one', () => {
    expect(() => parseUpstream(up(GOOD.slice(1)), { counts: SMALL })).toThrow(/level 1: 1 rows, expected 2/);
    expect(() => parseUpstream(up([...GOOD, ['7-9', '', '好', '好', 'hǎo', '']]), { counts: SMALL })).toThrow(/level 7-9: 2 rows/);
  });
  it('fails on a non-Han word and on an entry that is not word + digits', () => {
    const bad = GOOD.map((r) => [...r]);
    bad[0][3] = bad[0][4] = '爱A';
    expect(() => parseUpstream(up(bad), { counts: SMALL })).toThrow(/not Han characters only/);
    const bad2 = GOOD.map((r) => [...r]);
    bad2[2][3] = '本x';
    expect(() => parseUpstream(up(bad2), { counts: SMALL })).toThrow(/homograph number/);
  });
  it('fails on a level out of order and on an index gap', () => {
    const swapped = [GOOD[0], GOOD[2], GOOD[1], GOOD[3]];
    expect(() => parseUpstream(up(swapped), { counts: SMALL })).toThrow(/level 1 after level 2/);
    const text = up(GOOD).replace('\n3\t', '\n5\t');
    expect(() => parseUpstream(text, { counts: SMALL })).toThrow(/index 5, expected 3/);
  });
  it('expects 11,000 rows by default', () => {
    expect(Object.values(LEVEL_COUNTS).reduce((a, b) => a + b)).toBe(11000);
    expect(() => parseUpstream(up(GOOD))).toThrow(/expected 11000/);
  });
});

describe('cross-check', () => {
  it('maps levelName to level and also', () => {
    expect(parseLevelName('四级（五级）')).toEqual({ level: '4', also: ['5'] });
    expect(parseLevelName('一级（二级）（四级）')).toEqual({ level: '1', also: ['2', '4'] });
    expect(parseLevelName('七-九级')).toEqual({ level: '7-9', also: [] });
    expect(parseLevelName('十级')).toBeNull();
  });
  const XC = (rows) => ['type,word,pinyin,cixing,sort,levelName', ...rows].join('\r\n') + '\r\n';
  const ours = () => normalize(parseUpstream(up(GOOD), { counts: SMALL })).rows;
  it('passes on equal lists and records differing pinyin in xc', () => {
    const rows = ours();
    const xc = parseCrossCheck(XC(['1,爱,ài,动,1,一级', '1,谁,shéi/shuí,代,2,一级（三级）', '1,本1,běn,量,1,二级', '1,一点儿,yìdiǎn r,,1,七-九级']), { counts: SMALL });
    const diffs = crossCheck(rows, xc);
    expect(diffs).toEqual([{ n: 4, level: '7-9', word: '一点儿', hom: '', ours: 'yìdiǎnr', theirs: 'yìdiǎn r', kind: 'punctuation' }]);
    expect(rows[3].xc).toBe('yìdiǎn r');
    expect(rows[0].xc).toBe('');
  });
  it('fails when the (entry, level) multisets or also levels differ', () => {
    const xc = parseCrossCheck(XC(['1,爱,ài,动,1,一级', '1,谁,shéi/shuí,代,2,一级（三级）', '1,本2,běn,量,1,二级', '1,一点儿,yìdiǎnr,,1,七-九级']), { counts: SMALL });
    expect(() => crossCheck(ours(), xc)).toThrow(/本1 level 2: 1 row\(s\) here, 0/);
    const xc2 = parseCrossCheck(XC(['1,爱,ài,动,1,一级', '1,谁,shéi/shuí,代,2,一级', '1,本1,běn,量,1,二级', '1,一点儿,yìdiǎnr,,1,七-九级']), { counts: SMALL });
    expect(() => crossCheck(ours(), xc2)).toThrow(/also "3" here, ""/);
  });
  it('pairs equal readings first inside one (entry, level)', () => {
    const rows = [
      { n: 1, word: '大意', hom: '', level: '1', also: [], pinyin: 'dàyì', alt: [], xc: '' },
      { n: 2, word: '大意', hom: '', level: '1', also: [], pinyin: 'dàyi', alt: [], xc: '' },
    ];
    const xc = [
      { entry: '大意', level: '1', also: [], pinyin: 'dàyi' },
      { entry: '大意', level: '1', also: [], pinyin: 'dàyì' },
    ];
    expect(crossCheck(rows, xc)).toEqual([]);
  });
});

describe('readings and ids (D3)', () => {
  const row = (n, word, pinyin, hom = '') => ({ n, word, hom, syls: syllablesOf(pinyin, word) });
  it('counts erhua r as a syllable and refuses a reading of the wrong length', () => {
    expect(syllablesOf('yìdiǎnr', '一点儿')?.map((s) => s.s)).toEqual(['yi', 'dian', 'r']);
    expect(syllablesOf('ài', '爱爱')).toBeNull();
    expect(() => normalize(parseUpstream(up([GOOD[0], GOOD[1], GOOD[2], ['7-9', '', '一点儿', '一点儿', 'yìdiǎn', '']]), { counts: SMALL }))).toThrow(/doesn't parse as 3/);
  });
  it('base id is the Excel id', () => {
    expect(hskId('女儿', syllablesOf('nǚ’ér', '女儿'))).toBe('v:女儿|nver');
  });
  it('只 ~1/~3, 本 ~3.1/~3.2, 为 with 3 members, 地方 ~45/~41; others keep the base id', () => {
    const rows = [
      row(1, '只', 'zhī'), row(2, '只', 'zhǐ'),
      row(3, '本', 'běn', '1'), row(4, '本', 'běn', '2'),
      row(5, '为', 'wèi'), row(6, '为', 'wéi', '1'), row(7, '为', 'wéi', '2'),
      row(8, '地方', 'dìfang'), row(9, '地方', 'dìfāng'),
      row(10, '调', 'tiáo', '1'),
    ];
    const groups = assignIds(rows);
    expect(rows.map((r) => r.id)).toEqual([
      'v:只|zhi~1', 'v:只|zhi~3',
      'v:本|ben~3.1', 'v:本|ben~3.2',
      'v:为|wei~4', 'v:为|wei~2.1', 'v:为|wei~2.2',
      'v:地方|difang~45', 'v:地方|difang~41',
      'v:调|tiao',
    ]);
    expect(groups.map((g) => g.length)).toEqual([2, 2, 3, 2]);
  });
  it('fails on a duplicate id', () => {
    expect(() => assignIds([row(1, '本', 'běn'), row(2, '本', 'běn')])).toThrow(/duplicate id v:本\|ben~3/);
  });
});

describe('id stability', () => {
  const prev = [{ n: 1, word: '只', num: 'zhi1', hom: '', id: 'v:只|zhi' }];
  it('keeps ids, refuses a change without an alias, accepts it with one', () => {
    expect(checkIdStability(prev, [{ ...prev[0] }])).toEqual([]);
    const next = [{ n: 1, word: '只', num: 'zhi1', hom: '', id: 'v:只|zhi~1' }];
    expect(checkIdStability(prev, next)[0]).toMatch(/id would change v:只\|zhi → v:只\|zhi~1; add/);
    expect(checkIdStability(prev, next, new Map([['v:只|zhi', 'v:只|zhi~1']]))).toEqual([]);
  });
  it('refuses to give an old id to another word or reading', () => {
    const next = [{ n: 1, word: '只', num: 'zhi3', hom: '', id: 'v:只|zhi' }];
    expect(checkIdStability(prev, next)[0]).toMatch(/belonged to another word/);
  });
  it('resolves alias chains and refuses reuse, cycles and dangling targets', () => {
    const ids = new Set(['c']);
    expect([...resolveAliases([{ old: 'a', new: 'b', line: 2 }, { old: 'b', new: 'c', line: 3 }], ids)]).toEqual([['a', 'c'], ['b', 'c']]);
    expect(() => resolveAliases([{ old: 'c', new: 'a', line: 2 }], ids)).toThrow(/never reused/);
    expect(() => resolveAliases([{ old: 'a', new: 'b', line: 2 }, { old: 'b', new: 'a', line: 3 }], ids)).toThrow(/cycle/);
    expect(() => resolveAliases([{ old: 'a', new: 'x', line: 2 }], ids)).toThrow(/not an id/);
  });
});

describe('TSV', () => {
  it('round-trips rows and meta', () => {
    const { rows } = normalize(parseUpstream(up(GOOD), { counts: SMALL }));
    const text = writeTsv(rows, { list: 'x', name: 'y z' });
    expect(text.startsWith('# list: x\n# name: y z\nn\tlevel\t')).toBe(true);
    const back = readTsv(text);
    expect(back.meta).toEqual({ list: 'x', name: 'y z' });
    expect(back.rows[1]).toMatchObject({ n: 2, also: ['3'], alt: ['shuí'], pinyin: 'shéi', num: 'shei2', id: 'v:谁|shei' });
    expect(writeTsv(back.rows, back.meta)).toBe(text);
  });
  it('fails on a malformed TSV', () => {
    const { rows } = normalize(parseUpstream(up(GOOD), { counts: SMALL }));
    const text = writeTsv(rows);
    expect(() => readTsv(text.replace('\t动\t', '\t动\t\t'))).toThrow(/12 columns/);
    expect(() => readTsv(text.replace('n\tlevel', 'n\tlvl'))).toThrow(/header/);
    const l = text.split('\n');
    expect(() => readTsv([l[0], l[2], l[1], ...l.slice(3)].join('\n'))).toThrow(/not after/);
  });
  it('reads small tables and refuses empty cells', () => {
    expect(readTable('n\tfield\tvalue\treason\n12\ten\tto go\tclearer\n', ['n', 'field', 'value', 'reason'])).toEqual([{ line: 2, n: '12', field: 'en', value: 'to go', reason: 'clearer' }]);
    expect(readTable('n\tfield\tvalue\treason\n', ['n', 'field', 'value', 'reason'])).toEqual([]);
    expect(() => readTable('n\tfield\tvalue\treason\n12\ten\t\tx\n', ['n', 'field', 'value', 'reason'], 'o.tsv')).toThrow(/o.tsv:2/);
  });
});

describe('reading classes and glosses (D11)', () => {
  it('classifies readings', () => {
    expect(readingClass('ai4', 'ai4', '爱')).toBe('exact');
    expect(readingClass('yi4 dian3 r5', 'yi1 dian3 r5', '一点儿')).toBe('sandhi');
    expect(readingClass('bu2 ke4 qi5', 'bu4 ke4 qi5', '不客气')).toBe('sandhi');
    expect(readingClass('yi4 dian3 r5', 'yi1 dianr3', '一点儿')).toBe('erhua');
    expect(readingClass('wan2 r5', 'wanr2', '玩儿')).toBe('erhua');
    expect(readingClass('di4 fang5', 'di4 fang1', '地方')).toBe('neutral');
    expect(readingClass('xia4 zai4', 'xia4 zai3', '下载')).toBe('tone');
    expect(readingClass('hao3', 'hao4', '好')).toBe('tone');
    expect(readingClass('xie4 lou4', 'xie4 lu4', '泄露')).toBe('missing');
    expect(readingClass('ai4', '', '爱')).toBe('missing');
    // a tone change on a character other than 一/不 is not sandhi
    expect(readingClass('hao2 ke4', 'hao3 ke4', '好客')).toBe('tone');
  });
  it('takes the best class over all readings', () => {
    expect(bestReading('di4 fang5', ['di4 fang1', 'di4 fang5'], '地方')).toEqual({ cls: 'exact', i: 1 });
    expect(bestReading('di4 fang5', ['di4 fang1'], '地方')).toEqual({ cls: 'neutral', i: 0 });
    expect(bestReading('a1', [], '啊')).toEqual({ cls: 'missing', i: -1 });
  });
  const 还 = [['hai2', 'still/yet/also'], ['huan2', 'to return (something)/to repay']];
  const 还fr = [['huan2', 'rendre/restituer'], ['hai2', 'encore/toujours']];
  it('takes the meaning of the matching reading (还 hái vs huán)', () => {
    expect(pickGloss({ word: '还', num: 'hai2', e: 还, f: 还fr })).toMatchObject({ cls: 'exact', reading: 'hai2', how: 'match', en: 'still; yet; also', fa: 'encore; toujours' });
    expect(pickGloss({ word: '还', num: 'huan2', e: 还, f: 还fr })).toMatchObject({ reading: 'huan2', en: 'to return (something); to repay', fa: 'rendre; restituer' });
  });
  it('uses written definitions only for a word with one syllabus row', () => {
    const written = { en: 'still (written)', fr: 'encore (écrit)' };
    expect(pickGloss({ word: '还', num: 'hai2', e: 还, f: 还fr, written, single: true })).toMatchObject({ en: 'still (written)', fr: 'encore (écrit)', src: { en: 'written' } });
    const g = pickGloss({ word: '还', num: 'hai2', e: 还, f: 还fr, written, single: false });
    expect(g.en).toBe('still; yet; also');
    expect(g.fr).toBeUndefined();
  });
  it('falls back to an override reading, then the single same-letters reading (flagged), else none', () => {
    const e = [['xia4 zai3', 'to download'], ['xia4 zai4', 'to unload']];
    expect(pickGloss({ word: '下载', num: 'xia1 zai1', e, override: { reading: 'xia4 zai3' } })).toMatchObject({ cls: 'tone', how: 'override', reading: 'xia4 zai3', en: 'to download' });
    expect(pickGloss({ word: '下载', num: 'xia1 zai1', e })).toMatchObject({ cls: 'tone', how: 'none', reading: '' });
    expect(pickGloss({ word: '下载', num: 'xia4 zai1', e: e.slice(0, 1) })).toMatchObject({ how: 'letters', flagged: true, en: 'to download' });
    const bad = pickGloss({ word: '下载', num: 'xia1 zai1', e, override: { reading: 'xia4 zai5' } });
    expect(bad.how).toBe('none');
    expect(bad.problems[0]).toMatch(/not a CC-CEDICT reading/);
  });
  it('applies en/fa overrides last and finds CFDICT by the row reading when CC-CEDICT has none', () => {
    const g = pickGloss({ word: '佛', num: 'fo2', e: [['fu2', 'seemingly']], f: [['fo2', 'Bouddha/bouddhisme']], override: { en: 'Buddha' } });
    expect(g).toMatchObject({ cls: 'missing', en: 'Buddha', fa: 'Bouddha; bouddhisme', src: { en: 'override', fa: 'cfdict' } });
    expect(pickGloss({ word: '佛', num: 'fo2', f: [['fo2', 'Bouddha']], override: { fa: 'le Bouddha' } }).fa).toBe('le Bouddha');
  });
});
