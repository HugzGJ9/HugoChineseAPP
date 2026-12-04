// HSK example files (plan 2026-12-04-hsk-examples WP2): file checks, chunk names, fetching and memoising, and the
// built files.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error the project has no @types/node; vitest runs on Node
import { existsSync, readFileSync } from 'node:fs';
import { exampleFile, loadHskExamples, parseHskExampleFile, peekHskExamples, setHskExamplesForTests } from './examples';
import { hskWords, parseHskIndex, parseHskLevel, setHskDataForTests } from './load';
import { hskFixture } from './fixture';
import type { HskLevel } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
  setHskDataForTests(undefined);
  setHskExamplesForTests(undefined);
});

const AI = { z: '我爱我的家。', p: 'wǒ ài wǒ de jiā.', e: 'I love my family.', f: "J'aime ma famille.", t: 123456 };
const AI2 = { z: '妈妈爱我。', e: 'Mum loves me.', f: "Maman m'aime." };
const ZHI = { z: '我有一只猫。', e: 'I have a cat.', f: "J'ai un chat." };
const goodFile = () => JSON.parse(JSON.stringify({ v: 1, level: '1', c: 0, w: { 'v:爱|ai': [AI, AI2], 'v:只|zhi~1': [ZHI] } }));

describe('parseHskExampleFile', () => {
  it('accepts a good file, keeps known fields only, and allows an empty map', () => {
    const f = parseHskExampleFile({ ...goodFile(), extra: 1 }, '1', 0);
    expect(f.w['v:爱|ai']).toEqual([AI, AI2]);
    expect(f.w['v:只|zhi~1']).toEqual([ZHI]);
    expect((f as unknown as Record<string, unknown>).extra).toBeUndefined();
    const g = goodFile();
    (g.w['v:爱|ai'][0] as Record<string, unknown>).more = 'x';
    expect(parseHskExampleFile(g, '1', 0).w['v:爱|ai'][0]).toEqual(AI);
    expect(parseHskExampleFile({ v: 1, level: '7-9', c: 27, w: {} }, '7-9', 27).w).toEqual({});
  });

  it('refuses malformed files', () => {
    const entry = (over: Record<string, unknown>) => ({ ...goodFile(), w: { 'v:爱|ai': [AI, { ...AI2, ...over }] } });
    const bad: [string, unknown][] = [
      ['not an object', null],
      ['array', []],
      ['version', { ...goodFile(), v: 2 }],
      ['level', { ...goodFile(), level: '2' }],
      ['chunk', { ...goodFile(), c: 1 }],
      ['w missing', { ...goodFile(), w: undefined }],
      ['w array', { ...goodFile(), w: [] }],
      ['w string', { ...goodFile(), w: 'x' }],
      ['list not an array', { ...goodFile(), w: { 'v:爱|ai': AI } }],
      ['key not an id', { ...goodFile(), w: { 爱: [AI] } }],
      ['entry not an object', { ...goodFile(), w: { 'v:爱|ai': ['我爱你。'] } }],
      ['no z', entry({ z: undefined })],
      ['empty z', entry({ z: '' })],
      ['no e', entry({ e: undefined })],
      ['empty e', entry({ e: '' })],
      ['no f', entry({ f: undefined })],
      ['empty f', entry({ f: '' })],
      ['p not a string', entry({ p: 3 })],
      ['t a string', entry({ t: '123' })],
      ['t NaN', entry({ t: NaN })],
    ];
    for (const [what, x] of bad) expect(() => parseHskExampleFile(x, '1', 0), what).toThrow();
  });
});

describe('exampleFile', () => {
  it('maps positions to chunks at the boundaries', () => {
    expect(exampleFile('1', 1, 200)).toBe('1_0.json');
    expect(exampleFile('1', 200, 200)).toBe('1_0.json');
    expect(exampleFile('1', 201, 200)).toBe('1_1.json');
    expect(exampleFile('1', 300, 200)).toBe('1_1.json');
    expect(exampleFile('7-9', 5600, 200)).toBe('7-9_27.json');
    expect(exampleFile('7-9', 5401, 200)).toBe('7-9_27.json');
    expect(exampleFile('7-9', 5400, 200)).toBe('7-9_26.json');
    expect(exampleFile('4', 1, 1)).toBe('4_0.json');
    expect(exampleFile('4', 2, 1)).toBe('4_1.json');
  });
});

describe('loadHskExamples (injected files)', () => {
  it('gives the sentences of a word, [] for an unknown id, and peek after a load', async () => {
    setHskExamplesForTests({ '1_0.json': goodFile() });
    const ref = { level: '1' as const, k: 1 };
    expect(peekHskExamples('v:爱|ai', ref)).toBeUndefined();
    const got = await loadHskExamples('v:爱|ai', ref);
    expect(got).toEqual([
      { zh: AI.z, py: AI.p, en: AI.e, fr: AI.f, t: AI.t },
      { zh: AI2.z, en: AI2.e, fr: AI2.f },
    ]);
    expect(peekHskExamples('v:爱|ai', ref)).toBe(got);
    expect(await loadHskExamples('v:爱|ai', ref)).toBe(got);
    expect(await loadHskExamples('v:没有|meiyou', { level: '1', k: 7 })).toEqual([]);
    expect(peekHskExamples('v:没有|meiyou', { level: '1', k: 7 })).toEqual([]);
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 0 })).toEqual([]);
  });

  it('refuses a malformed file whole, and fails when told to', async () => {
    setHskExamplesForTests({ '1_0.json': { ...goodFile(), c: 3 } });
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 })).toEqual([]);
    expect(peekHskExamples('v:爱|ai', { level: '1', k: 1 })).toBeUndefined();
    setHskExamplesForTests(null);
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 })).toEqual([]);
    setHskExamplesForTests({});
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 })).toEqual([]);
  });
});

describe('loadHskExamples (fetching)', () => {
  function serve(files: Record<string, unknown>) {
    const seen: string[] = [];
    const fail = { next: 0 };
    vi.stubGlobal('location', { href: 'https://example.test/HugoChineseAPP/#/sheets' });
    vi.stubGlobal('fetch', async (url: string) => {
      seen.push(url);
      if (fail.next > 0) {
        fail.next--;
        return new Response('down', { status: 503 });
      }
      const name = url.replace('https://example.test/HugoChineseAPP/hsk/v1/', '');
      if (!(name in files)) return new Response('missing', { status: 404 });
      return new Response(JSON.stringify(files[name]), { status: 200 });
    });
    return { seen, fail };
  }
  const opts = { base: '/HugoChineseAPP/hsk/v1/' };
  const index = (x?: unknown) => ({ ...JSON.parse(JSON.stringify(hskFixture().index)), ...(x ? { x } : {}) });

  it('without x in the index: [] and no example fetch', async () => {
    const { seen } = serve({ 'index.json': index() });
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts)).toEqual([]);
    expect(peekHskExamples('v:爱|ai', { level: '1', k: 1 })).toEqual([]);
    expect(await loadHskExamples('v:只|zhi~1', { level: '1', k: 4 }, opts)).toEqual([]);
    expect(seen).toEqual(['https://example.test/HugoChineseAPP/hsk/v1/index.json']);
  });

  it('reads x from the index, fetches each file once for two ids, and reads the right chunk', async () => {
    const { seen } = serve({
      'index.json': index({ dir: 'ex', chunk: 3 }),
      'ex/1_0.json': goodFile(),
      'ex/1_1.json': { v: 1, level: '1', c: 1, w: { 'v:只|zhi~1': [ZHI] } },
    });
    const [a, b] = await Promise.all([loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts), loadHskExamples('v:本|ben~3.1', { level: '1', k: 2 }, opts)]);
    expect(a.map((s) => s.zh)).toEqual([AI.z, AI2.z]);
    expect(b).toEqual([]);
    expect(seen.filter((u) => u.includes('/ex/'))).toEqual(['https://example.test/HugoChineseAPP/hsk/v1/ex/1_0.json']);
    expect(seen.filter((u) => u.endsWith('index.json'))).toHaveLength(1);
    // k = 4 with chunk 3 → 1_1.json
    expect(peekHskExamples('v:只|zhi~1', { level: '1', k: 4 })).toBeUndefined();
    expect((await loadHskExamples('v:只|zhi~1', { level: '1', k: 4 }, opts)).map((s) => s.zh)).toEqual([ZHI.z]);
    expect(peekHskExamples('v:只|zhi~1', { level: '1', k: 4 })!.map((s) => s.zh)).toEqual([ZHI.z]);
    expect(seen.filter((u) => u.includes('/ex/'))).toHaveLength(2);
  });

  it('a failed fetch gives [], then the next call retries and succeeds', async () => {
    const { seen, fail } = serve({ 'index.json': index({ dir: 'x', chunk: 200 }), 'x/1_0.json': goodFile() });
    await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts); // loads the index
    setHskExamplesForTests(undefined);
    seen.length = 0;
    fail.next = 1; // the index fails this time
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts)).toEqual([]);
    expect(peekHskExamples('v:爱|ai', { level: '1', k: 1 })).toBeUndefined();
    expect((await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts))).toHaveLength(2);
    expect(seen.filter((u) => u.endsWith('index.json'))).toHaveLength(2);

    setHskExamplesForTests(undefined);
    await loadHskExamples('v:没有|meiyou', { level: '1', k: 300 }, opts); // index loaded, 1_1.json missing → []
    seen.length = 0;
    fail.next = 1; // the example file fails
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts)).toEqual([]);
    expect(peekHskExamples('v:爱|ai', { level: '1', k: 1 })).toBeUndefined();
    const ok = await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts);
    expect(ok).toHaveLength(2);
    expect(peekHskExamples('v:爱|ai', { level: '1', k: 1 })).toBe(ok);
    expect(seen).toEqual(['https://example.test/HugoChineseAPP/hsk/v1/x/1_0.json', 'https://example.test/HugoChineseAPP/hsk/v1/x/1_0.json']);
  });

  it('a malformed file is refused and retried on the next open', async () => {
    const files: Record<string, unknown> = { 'index.json': index({ dir: 'x', chunk: 200 }), 'x/1_0.json': { ...goodFile(), level: '2' } };
    const { seen } = serve(files);
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts)).toEqual([]);
    files['x/1_0.json'] = goodFile();
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts)).toHaveLength(2);
    expect(seen.filter((u) => u.endsWith('x/1_0.json'))).toHaveLength(2);
  });

  it('uses the index injected for the lists', async () => {
    setHskDataForTests({ ...hskFixture(), index: { ...hskFixture().index, x: { dir: 'x', chunk: 200 } } });
    const { seen } = serve({ 'x/1_0.json': goodFile() });
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 }, opts)).toHaveLength(2);
    expect(seen).toEqual(['https://example.test/HugoChineseAPP/hsk/v1/x/1_0.json']);
  });

  it('never throws without a page (node)', async () => {
    expect(await loadHskExamples('v:爱|ai', { level: '1', k: 1 })).toEqual([]);
  });
});

// The files `npm run build` writes (skipped when public/hsk/v1/x is absent, e.g. before the first build).
const dir = new URL('../../../public/hsk/v1/', import.meta.url);
const exists = existsSync as (u: URL) => boolean;
const read = (name: string) => JSON.parse((readFileSync as (u: URL, e: 'utf8') => string)(new URL(name, dir), 'utf8'));
const built = exists(new URL('index.json', dir)) && exists(new URL('x/', dir));

describe.skipIf(!built)('built example files (public/hsk/v1/x)', () => {
  it('every chunk of every level exists and parses; ids sit in their chunk; at most 2 sentences each', () => {
    const index = parseHskIndex(read('index.json'));
    expect(index.x).toBeDefined();
    const { dir: xdir, chunk } = index.x!;
    const levels = index.levels.map((l) => parseHskLevel(read(l.file), l.level as HskLevel));
    const { notes, refs } = hskWords({ index, levels });
    const where = new Map(notes.map((n, i) => [n.id, refs[i]]));
    let files = 0;
    let words = 0;
    for (const l of index.levels) {
      const chunks = Math.ceil(l.count / chunk);
      for (let c = 0; c < chunks; c++) {
        const name = `${l.level}_${c}.json`;
        expect(exists(new URL(`${xdir}/${name}`, dir)), name).toBe(true);
        const f = parseHskExampleFile(read(`${xdir}/${name}`), l.level, c);
        files++;
        for (const [id, list] of Object.entries(f.w)) {
          words++;
          const ref = where.get(id);
          expect(ref, `${name} ${id}`).toBeDefined();
          expect(ref!.level, id).toBe(l.level);
          expect(exampleFile(l.level, ref!.k, chunk), id).toBe(name);
          expect(list.length, id).toBeGreaterThan(0);
          expect(list.length, id).toBeLessThanOrEqual(2);
          for (const s of list) expect(s.e.trim() && s.f.trim(), id).toBeTruthy();
        }
      }
      expect(exists(new URL(`${xdir}/${l.level}_${chunks}.json`, dir)), `${l.level}_${chunks}.json`).toBe(false);
    }
    if (chunk === 200) expect(files).toBe(56);
    expect(words).toBeLessThanOrEqual(11000);
  });
});
