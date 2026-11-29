import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { defShard, parseDefs } from './build-defs.mjs';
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
});
