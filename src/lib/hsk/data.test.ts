// Checks the committed HSK list (data/hsk/hsk30-2025.tsv) against the app's own pinyin code, independently of the
// scripts that wrote it (plan .claude/plans/2026-12-02-hsk30-lists.md, D3, WP1). Runs in CI before the build: a
// change in pinyin.ts that would move a reading or an id fails here.
import { describe, expect, it } from 'vitest';
// @ts-expect-error the project has no @types/node; vitest runs on Node
import { readFileSync } from 'node:fs';
import { parsePinyin, toNumbered, toToneless } from '../pinyin';

const LEVEL_COUNTS: Record<string, number> = { 1: 300, 2: 200, 3: 500, 4: 1000, 5: 1600, 6: 1800, '7-9': 5600 };
const COLUMNS = ['n', 'level', 'also', 'word', 'hom', 'pinyin', 'alt', 'num', 'id', 'pos', 'xc'];

const read = readFileSync as (url: URL, enc: 'utf8') => string;
const text = read(new URL('../../../data/hsk/hsk30-2025.tsv', import.meta.url), 'utf8');
const lines = text.split('\n').filter((l) => l && !l.startsWith('#'));
const header = lines[0].split('\t');
const rows = lines.slice(1).map((l) => Object.fromEntries(l.split('\t').map((v, i) => [COLUMNS[i], v])) as Record<string, string>);

describe('committed HSK list', () => {
  it('has the header, 11,000 rows in order and the level counts', () => {
    expect(header).toEqual(COLUMNS);
    expect(lines.slice(1).every((l) => l.split('\t').length === COLUMNS.length)).toBe(true);
    expect(rows.length).toBe(11000);
    expect(rows.map((r) => Number(r.n))).toEqual(rows.map((_, i) => i + 1));
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.level] = (counts[r.level] ?? 0) + 1;
    expect(counts).toEqual(Object.fromEntries(Object.entries(LEVEL_COUNTS)));
  });

  it('has unique ids without # or @', () => {
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(rows.filter((r) => /[#@]/.test(r.id))).toEqual([]);
  });

  it('num is the app reading of the printed pinyin, one syllable per character', () => {
    const bad = rows.filter((r) => {
      const p = parsePinyin(r.pinyin);
      return !p.ok || p.syls.length !== [...r.word].length || toNumbered(p.syls, ' ') !== r.num;
    });
    expect(bad.map((r) => `${r.n} ${r.word} ${r.pinyin} ${r.num}`)).toEqual([]);
  });

  it('base id is v:word|toneless, and ~ appears only in groups of 2 or more, with the tone digits', () => {
    const base = (r: Record<string, string>) => `v:${r.word}|${toToneless(parsePinyin(r.pinyin).syls)}`;
    const groups = new Map<string, number>();
    for (const r of rows) groups.set(base(r), (groups.get(base(r)) ?? 0) + 1);
    const bad = rows.filter((r) => {
      const b = base(r);
      if ((groups.get(b) ?? 0) < 2) return r.id !== b;
      const tones = parsePinyin(r.pinyin).syls.map((s) => s.t).join('');
      return r.id !== `${b}~${tones}${r.hom ? `.${r.hom}` : ''}`;
    });
    expect(bad.map((r) => `${r.n} ${r.id}`)).toEqual([]);
    expect([...groups.values()].filter((n) => n > 1).length).toBe(87);
  });

  it('ships the upstream licence and the attribution', () => {
    const licence = read(new URL('../../../data/hsk/LICENSE', import.meta.url), 'utf8');
    expect(licence).toMatch(/^MIT License\n\nCopyright \(c\) 2026 Alvaro Serrano\n/);
    const source = read(new URL('../../../data/hsk/SOURCE.md', import.meta.url), 'utf8');
    expect(source).toContain('HSK vocabulary lists: 新版HSK考试大纲 (CLEC, Nov 2025), extracted by Alvaro Serrano, github.com/harukicoder/hsk30 @90c82a2, MIT licence.');
    expect(text).toContain('# attribution: HSK vocabulary lists: 新版HSK考试大纲');
  });
});
