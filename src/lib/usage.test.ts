import { describe, expect, it } from 'vitest';
import { meaningOverlap, usagePatterns } from './usage';

describe('meaningOverlap', () => {
  it('counts shared meaning words in the first senses', () => {
    expect(meaningOverlap(['type', 'category', 'genre'], ['kind', 'genus', 'type', 'category'])).toBe(1);
    expect(meaningOverlap(['type; category'], ['kind; type; category'])).toBe(2);
  });
  it('is 0 for unrelated words and ignores later senses', () => {
    expect(meaningOverlap(['to eat'], ['to drink'])).toBe(0);
    expect(meaningOverlap(['type'], ['a', 'b', 'c', 'type'])).toBe(0);
  });
});

describe('usagePatterns', () => {
  it('finds neighbours seen in two sentences or more', () => {
    const s = ['你喜欢什么类型的电影？', '他是什么类型的人？', '这种类型很少见。'];
    expect(usagePatterns('类型', s)).toEqual(['什么类型']);
  });
  it('skips filler neighbours and keeps the longer chunk', () => {
    const s = ['水果种类很多。', '这里的种类很多。', '种类很多啊'];
    expect(usagePatterns('种类', s)).toEqual(['种类很多']);
  });
  it('counts a chunk once per sentence and gives nothing for too few examples', () => {
    expect(usagePatterns('类型', ['什么类型什么类型'])).toEqual([]);
    expect(usagePatterns('', ['abc'])).toEqual([]);
  });
});
