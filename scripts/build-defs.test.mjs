import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { defShard, parseDefs, parseSimilar } from './build-defs.mjs';
import { defShard as runtimeShard } from '../src/lib/defs';

describe('build-defs', () => {
  it('parses lines and skips comments', () => {
    const m = parseDefs('# c\n类型\ttype\tWhich type.\ttype\tQuel type.\n种类\tkind\n');
    expect(m.get('类型')).toEqual({ en: 'type', eu: 'Which type.', fr: 'type', fu: 'Quel type.' });
    expect(m.get('种类')).toEqual({ en: 'kind' });
  });
  it('rejects a line without a definition', () => {
    expect(() => parseDefs('类型\t\t', 'x.tsv')).toThrow(/x.tsv:1/);
  });
  it('shards the same way as the app', () => {
    for (const w of ['类型', '身份', '好', '名胜古迹']) expect(defShard(w)).toBe(runtimeShard(w));
  });
  it('every source file parses, each line has 5 columns and short definitions', () => {
    for (const f of readdirSync('data/defs').filter((x) => x.endsWith('.tsv'))) {
      const text = readFileSync(`data/defs/${f}`, 'utf8');
      for (const line of text.split('\n').filter((l) => l.trim() && !l.startsWith('#'))) {
        const cols = line.split('\t');
        expect(cols.length, `${f}: ${line}`).toBe(5);
        expect(cols[1].length, `${f}: ${cols[0]} en too long`).toBeLessThanOrEqual(40);
        expect(cols[3].length, `${f}: ${cols[0]} fr too long`).toBeLessThanOrEqual(45);
      }
      expect(parseDefs(text, f).size).toBeGreaterThan(0);
    }
  });
  it('parses near-synonym pairs, max 3 per word, no duplicates', () => {
    const m = parseSimilar('造成\t导致\tdao3 zhi4\tBad result.\tRésultat négatif.\n造成\t导致\tdao3 zhi4\tx\ty\n');
    expect(m.get('造成')).toEqual([['导致', 'dao3 zhi4', 'Bad result.', 'Résultat négatif.']]);
    expect(() => parseSimilar('造成\t造成\tzao4\ta\tb', 'y.tsv')).toThrow(/y.tsv:1/);
    expect(() => parseSimilar('造成\t导致\tdǎozhì\ta\tb', 'y.tsv')).toThrow(/pinyin/);
  });
  it('every near-synonym file parses with short lines', () => {
    for (const f of readdirSync('data/similar').filter((x) => x.endsWith('.tsv'))) {
      const text = readFileSync(`data/similar/${f}`, 'utf8');
      for (const line of text.split('\n').filter((l) => l.trim() && !l.startsWith('#'))) {
        const cols = line.split('\t');
        expect(cols[3].length, `${f}: ${cols[0]}→${cols[1]} en too long`).toBeLessThanOrEqual(130);
        expect(cols[4].length, `${f}: ${cols[0]}→${cols[1]} fr too long`).toBeLessThanOrEqual(150);
      }
      parseSimilar(text, f);
    }
  });
});
