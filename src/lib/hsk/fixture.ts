// Test helper (not shipped: only tests import it): small HSK lists in the shape of public/hsk/v1, for
// `setHskDataForTests`. Every level exists; counts match the words given.
import type { HskData } from './load';
import { HSK_LEVELS, type HskLevel, type HskLevelFile, type HskWordJson } from './types';

/** A word: its level, then the JSON fields (n defaults to its position in the whole list, from 1). */
export type FixtureWord = { level: HskLevel } & Omit<HskWordJson, 'n'> & { n?: number };

/** The default sample: collision groups (只, 本), erhua, an alt form, plain words on several levels. */
export const SAMPLE: FixtureWord[] = [
  { level: '1', i: 'v:爱|ai', w: '爱', p: 'ài', q: 'ai4', pos: '动', en: 'to love' },
  { level: '1', i: 'v:本|ben~3.1', w: '本', p: 'běn', q: 'ben3', pos: '量', en: 'measure word for books' },
  { level: '1', i: 'v:本|ben~3.2', w: '本', p: 'běn', q: 'ben3', pos: '名', en: 'root' },
  { level: '1', i: 'v:只|zhi~1', w: '只', p: 'zhī', q: 'zhi1', pos: '量', en: 'measure word for animals' },
  { level: '1', i: 'v:一点儿|yidianr', w: '一点儿', p: 'yìdiǎnr', q: 'yi4 dian3 r5', pos: '数量' },
  { level: '1', i: 'v:那儿|nar', w: '那儿', p: 'nàr', q: 'na4 r5', pos: '代' },
  { level: '2', i: 'v:学习|xuexi', w: '学习', p: 'xuéxí', q: 'xue2 xi2', pos: '动、（名）', en: 'to study', fa: 'étudier' },
  { level: '3', i: 'v:只|zhi~3', w: '只', p: 'zhǐ', q: 'zhi3', pos: '副', en: 'only' },
  { level: '4', i: 'v:成功|chenggong', w: '成功', p: 'chénggōng', q: 'cheng2 gong1', pos: '形', also: ['5'] },
  { level: '5', i: 'v:谁|shei', w: '谁', p: 'shéi', q: 'shei2', pa: ['shui2'], pos: '代' },
  { level: '6', i: 'v:熟悉|shuxi', w: '熟悉', p: 'shúxī', q: 'shu2 xi1', pos: '动' },
  { level: '7-9', i: 'v:爱戴|aidai', w: '爱戴', p: 'àidài', q: 'ai4 dai4', pos: '动' },
];

export function hskFixture(words: FixtureWord[] = SAMPLE, aliases?: Record<string, string>): HskData {
  const levels: HskLevelFile[] = HSK_LEVELS.map((level) => ({ v: 1, level, w: [] }));
  words.forEach((x, i) => {
    const { level, n, ...rest } = x;
    levels.find((f) => f.level === level)!.w.push({ n: n ?? i + 1, ...rest });
  });
  return {
    index: {
      v: 1,
      list: 'test',
      built: '2026-12-02',
      total: words.length,
      levels: levels.map((f) => ({ level: f.level, file: `${f.level}.json`, count: f.w.length })),
      ...(aliases ? { aliases } : {}),
      source: { name: 'test', url: '', licence: 'MIT', attribution: 'test lists' },
    },
    levels,
  };
}
