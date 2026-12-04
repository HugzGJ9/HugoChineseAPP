// The HSK loader (plan 2026-12-02-hsk30-lists WP2 step 1): file checks, notes and refs, fetching, and the built files.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error the project has no @types/node; vitest runs on Node
import { existsSync, readFileSync } from 'node:fs';
import { HSK_ORDER, hskWords, levelWords, loadHskData, parseHskIndex, parseHskLevel, setHskDataForTests } from './load';
import { hskFixture } from './fixture';
import { HSK_LEVELS, type HskLevel } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
  setHskDataForTests(undefined);
});

const goodIndex = () => JSON.parse(JSON.stringify(hskFixture().index));

describe('parseHskIndex', () => {
  it('accepts a good index and ignores unknown fields', () => {
    const ix = parseHskIndex({ ...goodIndex(), extra: 1 });
    expect(ix.levels.map((l) => l.level)).toEqual([...HSK_LEVELS]);
    expect(ix.total).toBe(12);
    expect((ix as unknown as Record<string, unknown>).extra).toBeUndefined();
  });

  it('refuses malformed indexes', () => {
    const bad: [string, (x: Record<string, unknown>) => unknown][] = [
      ['not an object', () => null],
      ['version', (x) => ({ ...x, v: 2 })],
      ['no total', (x) => ({ ...x, total: '12' })],
      ['levels out of order', (x) => ({ ...x, levels: [...(x.levels as unknown[])].reverse() })],
      ['a level missing', (x) => ({ ...x, levels: (x.levels as unknown[]).slice(1) })],
      ['counts off', (x) => ({ ...x, total: 13 })],
      ['file name', (x) => ({ ...x, levels: (x.levels as { file: string }[]).map((l, i) => (i ? l : { ...l, file: '../x.json' })) })],
      ['aliases', (x) => ({ ...x, aliases: { a: 1 } })],
    ];
    for (const [what, f] of bad) expect(() => parseHskIndex(f(goodIndex())), what).toThrow();
  });

  it('copies a valid examples field (x) and drops a malformed one without throwing', () => {
    expect(parseHskIndex(goodIndex()).x).toBeUndefined();
    expect(parseHskIndex({ ...goodIndex(), x: { dir: 'x', chunk: 200, extra: 1 } }).x).toEqual({ dir: 'x', chunk: 200 });
    expect(parseHskIndex({ ...goodIndex(), x: { dir: 'x-2', chunk: 50, sample: true } }).x).toEqual({ dir: 'x-2', chunk: 50, sample: true });
    expect(parseHskIndex({ ...goodIndex(), x: { dir: 'x', chunk: 200, sample: 'yes' } }).x).toEqual({ dir: 'x', chunk: 200 });
    const bad: unknown[] = [null, 'x', [], { chunk: 200 }, { dir: '../x', chunk: 200 }, { dir: 'x/y', chunk: 200 }, { dir: '', chunk: 200 },
      { dir: 'x', chunk: 0 }, { dir: 'x', chunk: -200 }, { dir: 'x', chunk: 1.5 }, { dir: 'x', chunk: '200' }, { dir: 'x' }];
    for (const x of bad) {
      const ix = parseHskIndex({ ...goodIndex(), x });
      expect(ix.x, JSON.stringify(x)).toBeUndefined();
      expect(ix.total).toBe(12);
    }
  });
});

describe('parseHskLevel', () => {
  const file = () => JSON.parse(JSON.stringify(hskFixture().levels[0]));

  it('accepts a good file', () => {
    expect(parseHskLevel(file(), '1').w).toHaveLength(6);
  });

  it('refuses malformed files', () => {
    const word = (over: Record<string, unknown>) => {
      const f = file();
      f.w[2] = { ...f.w[2], ...over };
      return f;
    };
    expect(() => parseHskLevel(file(), '2')).toThrow(/level 1/);
    expect(() => parseHskLevel({ ...file(), v: 2 }, '1')).toThrow();
    expect(() => parseHskLevel({ ...file(), w: {} }, '1')).toThrow();
    expect(() => parseHskLevel(word({ n: '3' }), '1')).toThrow(/word 3/);
    expect(() => parseHskLevel(word({ i: '本|ben' }), '1')).toThrow(/word 3/);
    expect(() => parseHskLevel(word({ i: 3 }), '1')).toThrow();
    expect(() => parseHskLevel(word({ w: '' }), '1')).toThrow();
    expect(() => parseHskLevel(word({ p: null }), '1')).toThrow();
    expect(() => parseHskLevel(word({ q: undefined }), '1')).toThrow();
  });
});

describe('notes and refs', () => {
  it('builds one note per word, sharing frozen empty arrays', () => {
    const { notes, refs } = hskWords(hskFixture());
    expect(notes).toHaveLength(12);
    expect(refs).toHaveLength(12);
    const xuexi = notes.find((n) => n.id === 'v:学习|xuexi')!;
    expect(xuexi).toMatchObject({ kind: 'vocab', hanzi: '学习', pinyin: 'xuéxí', pinyinNum: 'xue2 xi2', en: 'to study', frAuto: 'étudier', studied: false, tags: ['HSK 2'] });
    expect(xuexi.order).toBe(HSK_ORDER + 7);
    expect(Object.isFrozen(xuexi.refs) && Object.isFrozen(xuexi.alts) && Object.isFrozen(xuexi.examples) && Object.isFrozen(xuexi.notes)).toBe(true);
    expect(xuexi.refs).toBe(notes[0].alts);
    expect(() => (xuexi.refs as unknown[]).push(1)).toThrow();
    expect(notes.find((n) => n.hanzi === '爱')!.en).toBe('to love');
    expect(notes.find((n) => n.hanzi === '那儿')!.en).toBe('');
    expect(notes.find((n) => n.hanzi === '谁')!.altPinyin).toEqual(['shui2']);
    expect(notes.find((n) => n.id === 'v:爱戴|aidai')!.tags).toEqual(['HSK 7–9']);
  });

  it('gives each ref its level, position in the level and syllabus index', () => {
    const { notes, refs } = hskWords(hskFixture());
    const at = (id: string) => refs[notes.findIndex((n) => n.id === id)];
    expect(at('v:爱|ai')).toEqual({ level: '1', n: 1, k: 1, p: 'ài', pos: '动' });
    expect(at('v:只|zhi~1')).toMatchObject({ level: '1', k: 4 });
    expect(at('v:只|zhi~3')).toMatchObject({ level: '3', n: 8, k: 1, p: 'zhǐ' });
    expect(at('v:成功|chenggong')).toMatchObject({ level: '4', k: 1, also: ['5'] });
  });

  it('keeps the notes of a level when another level arrives', () => {
    const d = hskFixture();
    const early = { index: d.index, levels: d.levels.slice(0, 6) };
    const a = hskWords(early);
    const b = hskWords(d);
    expect(a.notes).toHaveLength(11);
    expect(b.notes).toHaveLength(12);
    expect(b.notes[0]).toBe(a.notes[0]);
    expect(levelWords(d.levels[0]).notes[0]).toBe(a.notes[0]);
  });
});

describe('loadHskData', () => {
  it('returns injected data, or fails when told to', async () => {
    const d = hskFixture();
    setHskDataForTests(d);
    expect((await loadHskData()).levels).toHaveLength(7);
    expect((await loadHskData({ levels: ['7-9'] })).levels.map((l) => l.level)).toEqual(['7-9']);
    setHskDataForTests(null);
    await expect(loadHskData()).rejects.toThrow();
  });

  it('fails without a page (node)', async () => {
    await expect(loadHskData()).rejects.toThrow(/no page/);
  });

  function serve(files: Record<string, unknown>) {
    const seen: string[] = [];
    vi.stubGlobal('location', { href: 'https://example.test/HugoChineseAPP/#/sheets' });
    vi.stubGlobal('fetch', async (url: string) => {
      seen.push(url);
      const name = url.split('/').pop()!;
      if (!(name in files)) return new Response('missing', { status: 404 });
      return new Response(JSON.stringify(files[name]), { status: 200 });
    });
    return seen;
  }

  it('fetches the index, then the level files, and checks the counts', async () => {
    const d = hskFixture();
    const files: Record<string, unknown> = { 'index.json': d.index };
    for (const f of d.levels) files[`${f.level}.json`] = f;
    const seen = serve(files);
    const got = await loadHskData({ base: '/HugoChineseAPP/hsk/v1/' });
    expect(got.levels.map((l) => l.w.length)).toEqual([6, 1, 1, 1, 1, 1, 1]);
    expect(seen[0]).toBe('https://example.test/HugoChineseAPP/hsk/v1/index.json');
    expect(seen).toHaveLength(8);

    files['3.json'] = { ...d.levels[2], w: [] };
    await expect(loadHskData({ base: '/HugoChineseAPP/hsk/v1/' })).rejects.toThrow(/HSK 3: 0 words, the index says 1/);
    delete files['3.json'];
    await expect(loadHskData({ base: '/HugoChineseAPP/hsk/v1/' })).rejects.toThrow(/404/);
  });

  it('gives up after the timeout', async () => {
    vi.stubGlobal('location', { href: 'https://example.test/' });
    vi.stubGlobal(
      'fetch',
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
    );
    await expect(loadHskData({ timeoutMs: 20 })).rejects.toThrow(/timed out/);
  });
});

// The files `npm run build` writes (skipped when public/hsk/v1 is absent, e.g. before the first build).
const dir = new URL('../../../public/hsk/v1/', import.meta.url);
const built = (existsSync as (u: URL) => boolean)(new URL('index.json', dir));
const read = (name: string) => JSON.parse((readFileSync as (u: URL, e: 'utf8') => string)(new URL(name, dir), 'utf8'));

describe.skipIf(!built)('built lists (public/hsk/v1)', () => {
  it('parse, hold the level counts and give 11,000 notes with unique ids', () => {
    const index = parseHskIndex(read('index.json'));
    expect(index.levels.map((l) => l.count)).toEqual([300, 200, 500, 1000, 1600, 1800, 5600]);
    const levels = index.levels.map((l) => parseHskLevel(read(l.file), l.level as HskLevel));
    levels.forEach((f, i) => expect(f.w.length).toBe(index.levels[i].count));
    const { notes, refs } = hskWords({ index, levels });
    expect(notes).toHaveLength(11000);
    expect(new Set(notes.map((n) => n.id)).size).toBe(11000);
    expect(refs.map((r) => r.n)).toEqual(refs.map((_, i) => i + 1));
    expect(notes.filter((n) => n.id.includes('~'))).toHaveLength(175);
  });
});
