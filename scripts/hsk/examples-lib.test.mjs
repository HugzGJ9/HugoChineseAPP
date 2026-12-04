import { describe, expect, it } from 'vitest';
import { BOUNDS, PER_WORD, checkExamples, chunkFile, hskLexicon, lengthBounds, parseExamplesTsv, pickPinyin, pickTatoeba, pinyinDiffs, pinyinProblems, segmentHsk, wordStarts, writtenReadings, zhProblems } from './examples-lib.mjs';

// [level, word, num, also?, hom?] → readTsv-shaped rows; ids as in the real list (v:word|toneless, ~tones.hom in groups)
const SPEC = [
  ['1', '我', 'wo3'], ['1', '你', 'ni3'], ['1', '他', 'ta1'], ['1', '会', 'hui4'], ['1', '说', 'shuo1'], ['1', '中文', 'zhong1 wen2'],
  ['1', '明天', 'ming2 tian1'], ['2', '开会', 'kai1 hui4'], ['1', '没有', 'mei2 you3'], ['1', '钱', 'qian2'], ['1', '还', 'hai2'],
  ['7-9', '还', 'huan2'], ['5', '小姐', 'xiao3 jie3'], ['1', '在', 'zai4'], ['1', '一', 'yi1'], ['1', '个', 'ge4'],
  ['1', '一点儿', 'yi4 dian3 r5', ['7-9']], ['1', '地方', 'di4 fang5'], ['1', '朋友', 'peng2 you5'], ['2', '银行', 'yin2 hang2'],
  ['4', '行', 'xing2'], ['1', '书', 'shu1'], ['1', '的', 'de5'], ['1', '家', 'jia1'], ['1', '有', 'you3'], ['1', '这', 'zhe4'],
  ['1', '很', 'hen3'], ['1', '好', 'hao3'], ['1', '累', 'lei4'], ['1', '爱', 'ai4'], ['1', '两', 'liang3', [], '1'],
  ['4', '两', 'liang3', [], '2'], ['5', '大学', 'da4 xue2'], ['1', '学生', 'xue2 sheng5'], ['1', '大', 'da4'], ['1', '是', 'shi4'],
  ['1', '去', 'qu4'], ['1', '了', 'le5'],
  ['4', '热闹', 're4 nao5'], ['4', '嗯', 'ng4'],
];
const toneless = (num) => num.replace(/[0-9 ]/g, '');
const ROWS = SPEC.map(([level, word, num, also = [], hom = ''], i) => ({ n: i + 1, level, also, word, hom, pinyin: '', alt: [], num, pos: '', xc: '' }));
for (const r of ROWS) {
  const same = ROWS.filter((x) => x.word === r.word && toneless(x.num) === toneless(r.num));
  r.id = `v:${r.word}|${toneless(r.num)}${same.length > 1 ? `~${r.num.replace(/[^0-9]/g, '')}${r.hom ? `.${r.hom}` : ''}` : ''}`;
}
const LEX = hskLexicon(ROWS);
const row = (id) => ROWS.find((r) => r.id === id);
const seg = (zh, level = '1', o) => segmentHsk(zh, LEX, level, o).map((p) => p.s + (p.above ? '*' : '')).join('|');
const HEADER = 'id\tzh\tpinyin\ten\tfr\n';
const tsv = (...lines) => HEADER + lines.map((l) => l.join('\t')).join('\n') + '\n';
const check = (files, aliases) => checkExamples(files.map(([name, text]) => ({ name, text })), { rows: ROWS, aliases, lex: LEX });

describe('hskLexicon', () => {
  it('maps words, char levels (lowest containing word) and homographs (same word and reading)', () => {
    expect(LEX.words.get('还').map((r) => r.id)).toEqual(['v:还|hai', 'v:还|huan']);
    expect(LEX.charLevel.get('没')).toBe(0); // in 没有, HSK 1
    expect(LEX.charLevel.get('姐')).toBe(4);
    expect([...LEX.homographs].sort()).toEqual(['v:两|liang~3.1', 'v:两|liang~3.2']);
    expect(LEX.level.get(row('v:一点儿|yidianr'))).toBe(0);
  });
});

describe('segmentHsk', () => {
  it('cuts into HSK words, fewest pieces first', () => {
    expect(seg('我会说中文。')).toBe('我|会|说|中文|。');
    expect(seg('明天开会。')).toBe('明天|开会*|。');
    expect(seg('明天开会。', '2')).toBe('明天|开会|。');
  });
  it('prefers fewer above-level pieces, then the longest first piece', () => {
    expect(seg('大学生', '1')).toBe('大|学生'); // 大学 is HSK 5
    expect(seg('大学生', '5')).toBe('大学|生');
  });
  it('flags vocabulary above the level (L = 1)', () => {
    expect(seg('我没钱。')).toBe('我|没|钱|。'); // 没 is in 没有
    expect(seg('王')).toBe('王*'); // in no HSK 1 word
    expect(seg('小姐在。')).toBe('小姐*|在|。');
    expect(seg('我还书。', '1', { syls: ['wo3', 'hai2', 'shu1'] })).toBe('我|还|书|。');
    expect(seg('我还书。', '1', { syls: ['wo3', 'huan2', 'shu1'] })).toBe('我|还*|书|。');
    expect(seg('我还书。')).toBe('我|还|书|。'); // no pinyin: the lowest level of all rows
    expect(seg('小姐在。', '1', { word: '小姐' })).toBe('小姐|在|。'); // the word itself is exempt
  });
});

describe('strict match', () => {
  it('a 1–2 character word must be one piece', () => {
    const at = (zh, w) => wordStarts(zh, w, segmentHsk(zh, LEX, '1'));
    expect(at('明天开会。', '会')).toEqual([]);
    expect(at('我会说中文。', '会')).toEqual([1]);
    expect(at('我会说中文。', '中文')).toEqual([3]);
  });
  it('a 3+ character word counts anywhere', () => {
    const lex = hskLexicon([...ROWS, { ...ROWS[0], n: 99, word: '我一', num: 'wo3 yi1', id: 'v:我一|woyi' }, { ...ROWS[0], n: 100, word: '点儿', num: 'dian3 r5', id: 'v:点儿|dianr' }]);
    const pieces = segmentHsk('我一点儿', lex, '1');
    expect(pieces.map((p) => p.s)).toEqual(['我一', '点儿']);
    expect(wordStarts('我一点儿', '一点儿', pieces)).toEqual([1]);
  });
});

describe('written rows: zh, pinyin, bounds', () => {
  it('zh rules', () => {
    expect(zhProblems('我爱我的家。')).toEqual([]);
    expect(zhProblems('他说：“我爱你。”')).toEqual([]);
    expect(zhProblems('我有3个朋友。').join()).toMatch(/digit/);
    expect(zhProblems('我爱ABC。').join()).toMatch(/Latin/);
    expect(zhProblems('我 爱你。').join()).toMatch(/space/);
    expect(zhProblems('我爱你').join()).toMatch(/must end with/);
    expect(zhProblems('我爱你~。').join()).toMatch(/not allowed: ~/);
  });
  it('pinyin rules', () => {
    expect(pinyinProblems('wǒ ài wǒ de jiā.', '我爱我的家。')).toEqual({ syls: ['wo3', 'ai4', 'wo3', 'de5', 'jia1'], problems: [] });
    expect(pinyinProblems('wǒ ài jiā.', '我爱我的家。').problems.join()).toMatch(/exactly 5 syllable/);
    expect(pinyinProblems('wo3 ai4 wo3 de jia1.', '我爱我的家。').problems.join()).toMatch(/tone digit/);
    expect(pinyinProblems('Wǒ ài wǒ de jiā.', '我爱我的家。').problems.join()).toMatch(/uppercase/);
    expect(pinyinProblems('wǒ ài wǒ de jiā。', '我爱我的家。').problems.join()).toMatch(/not allowed: “。”/);
    expect(pinyinProblems("xī'ān hěn hǎo.", '西安很好。').problems).toEqual([]);
  });
  it('bounds per level and at least the word length + 2', () => {
    expect(BOUNDS['7-9']).toEqual([6, 22]);
    expect(lengthBounds('1', '我')).toEqual([4, 14]);
    expect(lengthBounds('3', '一点儿')).toEqual([5, 16]);
    expect(lengthBounds('1', '一点儿')).toEqual([5, 14]);
    expect(lengthBounds('7-9', '还')).toEqual([6, 22]);
    const { problems } = check([['1.tsv', tsv(['v:爱|ai', '我爱你。', 'wǒ ài nǐ.', 'I love you.', "Je t'aime."]), ]]);
    expect(problems).toEqual(['1.tsv:2 v:爱|ai: 3 Han characters, expected 4–14 for a level 1 word']);
  });
});

describe('written pinyin: syllable splits', () => {
  const split = (t, n) => writtenReadings(t, n);
  it('backtracks: no apostrophe needed before a consonant', () => {
    expect(split('rènao', 2)).toEqual({ readings: [['re4', 'nao5']], problems: [] });
    expect(split('yǐnèi', 2).readings).toEqual([['yi3', 'nei4']]);
    expect(split('xīnán', 2).readings).toEqual([['xi1', 'nan2']]);
    expect(split('hěngāo', 2).readings).toEqual([['hen3', 'gao1']]);
    expect(split('fāngàn', 2).readings).toEqual([['fan1', 'gan4']]);
    expect(split('yìdiǎnr', 3).readings).toEqual([['yi4', 'dian3', 'r5']]);
  });
  it('a syllable starting with a, o or e inside a word needs an apostrophe; none before a consonant', () => {
    expect(split("xī'ān", 2).readings).toEqual([['xi1', 'an1']]);
    expect(split("nǚ'ér", 2).readings).toEqual([['nv3', 'er2']]);
    expect(split('xīān', 2)).toEqual({ readings: [], problems: [] });
    expect(split("rè'nao", 2).problems).toEqual(["apostrophe before “n” in “rè'nao” (only before a, o, e)"]);
    expect(split("'ān", 1).problems).toEqual(["apostrophe at the edge of “'ān”"]);
    expect(pinyinProblems("tā hěn rè'nao.", '他很热闹。').problems).toEqual(["apostrophe before “n” in “rè'nao” (only before a, o, e)"]);
    expect(pinyinProblems('xīān hěn hǎo.', '西安很好。').problems.join()).toMatch(/exactly 4 syllable/);
  });
  it('ng (嗯) with or without a tone mark on n, as a whole word only', () => {
    for (const [t, tone] of [['ǹg', 4], ['ńg', 2], ['ňg', 3], ['ng', 5]]) expect(split(t, 1).readings).toEqual([[`ng${tone}`]]);
    expect(pinyinProblems('ǹg, wǒ hěn hǎo.', '嗯，我很好。')).toEqual({ syls: ['ng4', 'wo3', 'hen3', 'hao3'], problems: [] });
    expect(split('hng', 1).readings).toEqual([['hng5']]);
    expect(split('nǐng', 2).readings).toEqual([]); // n|ǐng: n only as a whole word
  });
  it('checkExamples accepts them', () => {
    const rows = [['v:热闹|renao', '我家很热闹。', 'wǒ jiā hěn rènao.', 'My home is lively.', 'Chez moi, c\'est animé.'], ['v:嗯|ng', '嗯，我家很好。', 'ǹg, wǒ jiā hěn hǎo.', 'Mm, I am fine.', 'Mm, je vais bien.']];
    const { problems, byId } = check([['4.tsv', tsv(...rows)]]);
    expect(problems).toEqual([]);
    expect(byId.size).toBe(2);
  });
});

describe('written rows: readings and vocabulary', () => {
  const one = (file, id, zh, py) => check([[file, tsv([id, zh, py, 'en', 'fr'])]]);
  it('还 read as the row says', () => {
    expect(one('7-9.tsv', 'v:还|huan', '我明天还你书。', 'wǒ míngtiān huán nǐ shū.').problems).toEqual([]);
    expect(one('7-9.tsv', 'v:还|huan', '我明天还你书。', 'wǒ míngtiān hái nǐ shū.').problems.join()).toMatch(/还 is read "hai2", the row says "huan2"/);
    // read huán, 还 is a 7-9 word: above level 1 for the 一 row
    expect(one('1.tsv', 'v:一|yi', '我还你一本书。', 'wǒ huán nǐ yì běn shū.').problems.join()).toMatch(/above level 1: 还 本/);
  });
  it('一个 read yí passes (sandhi); 地方 written dìfāng fails; 一点儿 yìdiǎnr passes', () => {
    expect(one('1.tsv', 'v:一|yi', '我有一个朋友。', 'wǒ yǒu yí gè péngyou.').problems).toEqual([]);
    expect(one('1.tsv', 'v:地方|difang', '这个地方很好。', 'zhège dìfāng hěn hǎo.').problems.join()).toMatch(/地方 is read "di4 fang1".*\(neutral\)/);
    expect(one('1.tsv', 'v:地方|difang', '这个地方很好。', 'zhège dìfang hěn hǎo.').problems).toEqual([]);
    expect(one('1.tsv', 'v:一点儿|yidianr', '我有一点儿累。', 'wǒ yǒu yìdiǎnr lèi.').problems).toEqual([]);
  });
  it('the word must be there as a word; vocabulary of the level or lower', () => {
    expect(one('1.tsv', 'v:会|hui', '明天开会。', 'míngtiān kāihuì.').problems.join()).toMatch(/doesn't contain 会 as a word/);
    expect(one('1.tsv', 'v:在|zai', '小姐在家。', 'xiǎojiě zài jiā.').problems.join()).toMatch(/above level 1: 小姐/);
    expect(one('1.tsv', 'v:在|zai', '王在家里。', 'wáng zài jiā lǐ.').problems.join()).toMatch(/above level 1: 王 里/);
  });
});

describe('written rows: TSV files', () => {
  const ok = ['v:爱|ai', '我爱我的家。', 'wǒ ài wǒ de jiā.', 'I love my family.', "J'aime ma famille."];
  const ok2 = ['v:爱|ai', '我很爱我的家。', 'wǒ hěn ài wǒ de jiā.', 'I really love my family.', "J'aime beaucoup ma famille."];
  const ok3 = ['v:爱|ai', '他很爱他的家。', 'tā hěn ài tā de jiā.', 'He really loves his family.', 'Il aime beaucoup sa famille.'];
  it('parses rows, skipping comments and blank lines', () => {
    const p = parseExamplesTsv('# batch 1\n\n' + tsv(ok) + '\n# end\n', 'data/hsk/examples/1.tsv');
    expect(p).toEqual({ level: '1', rows: [{ line: 4, id: 'v:爱|ai', zh: ok[1], pinyin: ok[2], en: ok[3], fr: ok[4] }], problems: [] });
    expect(parseExamplesTsv(HEADER, '7-9-a.tsv').level).toBe('7-9');
    expect(parseExamplesTsv(HEADER, '6-b2.tsv').level).toBe('6');
  });
  it('a bad header or file name throws', () => {
    expect(() => parseExamplesTsv('id\tzh\tpinyin\ten\n', '1.tsv')).toThrow(/header is/);
    for (const name of ['8.tsv', '7-9-A.tsv', 'hsk1.tsv', '1.txt']) expect(() => parseExamplesTsv(HEADER, name)).toThrow(/the name must be/);
    expect(check([['hsk1.tsv', tsv(ok)]]).problems.join()).toMatch(/hsk1.tsv: the name must be/);
  });
  it('column count, 3 rows for one id, the same zh twice', () => {
    expect(check([['1.tsv', HEADER + 'v:爱|ai\t我爱我的家。\twǒ ài wǒ de jiā.\tI love my family.\n']]).problems).toEqual(['1.tsv:2 v:爱|ai: 4 columns, expected 5 (id, zh, pinyin, en, fr)']);
    const three = check([['1.tsv', tsv(ok, ok2)], ['1-b.tsv', tsv(ok3)]]);
    expect(three.problems).toEqual(['1.tsv:3 v:爱|ai: more than 2 rows for this id']); // files read in name order: 1-b.tsv first
    expect(three.byId.get('v:爱|ai').map((x) => x.file)).toEqual(['1-b.tsv', '1.tsv']);
    expect(check([['1.tsv', tsv(ok, ok)]]).problems).toEqual(['1.tsv:3 v:爱|ai: the same zh twice for this id']);
  });
  it('unknown id, alias id, id of another level, en and fr', () => {
    expect(check([['1.tsv', tsv(['v:爱|aii', ...ok.slice(1)])]]).problems).toEqual(['1.tsv:2 v:爱|aii: unknown id (copy it from the gap list)']);
    const al = check([['1.tsv', tsv(['v:爱|ai~4', ...ok.slice(1)])]], new Map([['v:爱|ai~4', 'v:爱|ai']]));
    expect(al.problems).toEqual([]);
    expect(al.warnings).toEqual(['1.tsv:2 v:爱|ai~4: old id, read as v:爱|ai']);
    expect([...al.byId.keys()]).toEqual(['v:爱|ai']);
    expect(check([['2.tsv', tsv(ok)]]).problems).toEqual(['2.tsv:2 v:爱|ai: id of level 1, in a level 2 file']);
    expect(check([['1.tsv', tsv([...ok.slice(0, 3), '', ' x'])]]).problems).toEqual(['1.tsv:2 v:爱|ai: empty en', '1.tsv:2 v:爱|ai: fr has leading or trailing spaces']);
    expect(check([['1.tsv', tsv([...ok.slice(0, 3), 'x'.repeat(121), 'y'.repeat(141)])]]).problems).toHaveLength(2);
  });
  it('no files: nothing to check', () => {
    expect(check([])).toEqual({ byId: new Map(), problems: [], warnings: [] });
  });
});

describe('pickTatoeba', () => {
  // [id, zh, en, fr]
  const S = [
    [10, '我明天还你书。', 'I return your book tomorrow.', 'Je te rends ton livre demain.'],
    [11, '你还有钱吗？', 'Do you still have money?', "As-tu encore de l'argent ?"],
    [12, '小姐，我明天还你钱。', 'Miss, I pay you back tomorrow.', 'Mademoiselle, je te rembourse demain.'],
    [13, '我还你钱。', 'I pay you back.', 'Je te rembourse.'],
    [14, '我爱我的家。', 'I love my family.', ''],
    [15, '我很爱我的家。', 'I really love my family.', "J'aime beaucoup ma famille."],
    [16, '他很爱他的家。', 'He really loves his family.', 'Il aime beaucoup sa famille.'],
    [17, '我爱你。', 'I love you.', "Je t'aime."],
    [18, '小姐很爱他的家。', 'The lady loves his family.', 'La dame aime sa famille.'],
  ];
  const sentence = (i) => S[i];
  const ai = row('v:爱|ai');
  const pick = (o) => pickTatoeba({ lex: LEX, sentence, need: PER_WORD, ...o });
  it('one reading → x, with the en/fr and length filters', () => {
    const r = pick({ row: ai, entry: { e: [['ai4', 'love']], x: [4, 5, 6, 7] } });
    expect(r.picks.map((p) => p.t)).toEqual([15, 16]); // 14 has no fr, 17 is too short
    expect(r.picks[0]).toEqual({ t: 15, zh: S[5][1], en: S[5][2], fr: S[5][3] });
    expect(r.why).toBeUndefined();
  });
  it('in-level sentences first, then the rest, each in shard order', () => {
    expect(pick({ row: ai, entry: { e: [['ai4', 'love']], x: [8, 5, 6] } }).picks.map((p) => p.t)).toEqual([15, 16]);
    expect(pick({ row: ai, entry: { e: [['ai4', 'love']], x: [8, 5] } }).picks.map((p) => p.t)).toEqual([15, 18]);
  });
  it('skip and the written zh', () => {
    const r = pick({ row: ai, entry: { e: [['ai4', 'love']], x: [5, 6, 8] }, skip: new Set([16]), written: ['我很爱我的家。'], need: 2 });
    expect(r.picks.map((p) => p.t)).toEqual([18]);
    expect(r.skipped).toEqual([16]);
    expect(pick({ row: ai, entry: { e: [['ai4', 'love']], x: [5] }, need: 1 }).picks).toHaveLength(1);
    expect(pick({ row: ai, entry: { e: [['ai4', 'love']], x: [5] }, need: 0 })).toEqual({ picks: [], skipped: [] });
  });
  it('several readings → only xr[R]; no list → reading', () => {
    const entry = { e: [['hai2', 'still'], ['huan2', 'to return']], x: [1, 0, 2], xr: { huan2: [0, 2, 3] } };
    const r = pick({ row: row('v:还|huan'), entry, reading: 'huan2' });
    expect(r.picks.map((p) => p.t)).toEqual([10, 12]); // 13 has 5 Han, below 6 for 7-9
    expect(pick({ row: row('v:还|hai'), entry, reading: 'hai2' })).toEqual({ picks: [], why: 'reading', skipped: [] });
    expect(pick({ row: row('v:还|hai'), entry, reading: '' }).why).toBe('reading');
  });
  it('homograph, none, filtered', () => {
    expect(pick({ row: row('v:两|liang~3.1'), entry: { e: [['liang3', 'two']], x: [5] } }).why).toBe('homograph');
    expect(pick({ row: ai, entry: { e: [['ai4', 'love']] } }).why).toBe('none');
    expect(pick({ row: ai, entry: undefined }).why).toBe('none');
    const one = pick({ row: ai, entry: { e: [['ai4', 'love']], x: [5] } });
    expect([one.picks.length, one.why]).toEqual([1, 'none']);
    expect(pick({ row: ai, entry: { e: [['ai4', 'love']], x: [4, 7, 5] } }).why).toBe('filtered');
  });
});

describe('pickPinyin', () => {
  const READ = { 我: 'wo3', 明: 'ming2', 天: 'tian1', 还: 'hai2', 你: 'ni3', 书: 'shu1', 有: 'you3', 一: 'yi2', 个: 'ge4', 朋: 'peng2', 友: 'you3', 在: 'zai4', 银: 'yin2', 行: 'hang2', 很: 'hen3', 这: 'zhe4', 样: 'yang4' };
  const fake = (zh, opts) => {
    expect(opts).toEqual({ toneType: 'num', type: 'array', v: true, nonZh: 'removed' });
    return [...zh].filter((c) => /\p{Script=Han}/u.test(c)).map((c) => READ[c]);
  };
  const py = (zh, id) => pickPinyin({ zh, row: row(id), lex: LEX, pinyin: fake });
  it('no pinyin function: undefined', () => {
    expect(pickPinyin({ zh: '我爱你。', row: row('v:爱|ai'), lex: LEX, pinyin: null })).toBeUndefined();
  });
  it('还 forced to huán; 一个 keeps yí; 朋友 → péngyou', () => {
    expect(py('我明天还你书。', 'v:还|huan')).toMatch(/huán/);
    expect(py('我明天还你书。', 'v:还|hai')).toMatch(/hái/);
    const yi = py('我有一个朋友。', 'v:一|yi');
    expect(yi).toMatch(/yí/);
    expect(yi).toMatch(/péngyou\.$/);
  });
  it('行 inside 银行 is not forced for 行 xíng; alone it is', () => {
    expect(py('我在银行。', 'v:行|xing')).toMatch(/yínháng\.$/);
    expect(py('这样很行。', 'v:行|xing')).toMatch(/xíng\.$/);
  });
});

describe('pinyinDiffs', () => {
  it('ignores the word, 一/不 tones, neutral tones and erhua', () => {
    const r = row('v:还|huan');
    const zh = '我明天还你一本书。';
    const syls = ['wo3', 'ming2', 'tian5', 'huan2', 'ni3', 'yi4', 'ben3', 'shu1'];
    const theirs = ['wo3', 'ming2', 'tian1', 'hai2', 'ni3', 'yi1', 'ben3', 'shu4'];
    expect(pinyinDiffs({ zh, syls, theirs, row: r, lex: LEX })).toEqual([{ i: 7, ch: '书', written: 'shu1', theirs: 'shu4' }]);
  });
});

describe('chunkFile', () => {
  it('names the file of a position', () => {
    expect(chunkFile('1', 1)).toBe('1_0.json');
    expect(chunkFile('1', 200)).toBe('1_0.json');
    expect(chunkFile('1', 201)).toBe('1_1.json');
    expect(chunkFile('7-9', 5600)).toBe('7-9_27.json');
  });
});
