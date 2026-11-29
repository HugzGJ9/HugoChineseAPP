import { describe, expect, it } from 'vitest';
import { cleanPart, shortDef } from './shortdef';

describe('cleanPart', () => {
  it('drops long or noisy brackets and keeps short ones', () => {
    expect(cleanPart('status (social, legal etc)')).toBe('status');
    expect(cleanPart('to start (a task)')).toBe('to start (a task)');
    expect(cleanPart('capacity (as in "in his capacity as ..." 以 (yǐ) + ... + 的身份 (deshēnfèn))')).toBe('capacity');
  });
});

describe('shortDef', () => {
  it('turns the 身份 entry into a few core meanings', () => {
    const s = ["identity; aspect of one's identity (e.g. mayor, father, permanent resident); role; capacity (as in \"in his capacity as ...\" 以 (yǐ) + ... + 的身份 (deshēnfèn)); status (social, legal etc); position; rank"];
    expect(shortDef(s)).toBe('identity; role; capacity');
  });
  it('skips pointer senses and duplicates, works across senses', () => {
    expect(shortDef(['variant of 份[fen4]', 'part; share', 'Part'])).toBe('part; share');
    expect(shortDef(['surname Li', 'plum'])).toBe('plum');
  });
  it('falls back to a long meaning when nothing short is left, and gives "" for nothing', () => {
    expect(shortDef(['to take something very seriously and act on it'])).toBe('to take something very seriously and act on it');
    expect(shortDef(['see 身份[shen1 fen4]'])).toBe('');
  });
  it('keeps within the length budget', () => {
    expect(shortDef(['kind; genus; type; category; variety; species'], 3, 20)).toBe('kind; genus; type');
  });
});
