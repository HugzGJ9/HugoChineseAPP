// Loader of the HSK lists (plan 2026-12-02-hsk30-lists D1, D12, WP2 step 1): `hsk/v1/index.json`, then the level files
// in parallel, checked, and turned into in-memory notes. The files are precached by the service worker (`**/*.json`),
// so they load offline. Nothing is stored. A file that fails a check is refused whole: the store shows "couldn't load"
// with a Retry, never a partial or wrong list.
//
// Versioning: unknown fields are ignored (additive changes keep v1); an incompatible change goes to `hsk/v2/` with a new
// reader, so this one never meets it.
import type { Note } from '../types';
import { HSK_LEVELS, type HskExamplesIndex, type HskIndexFile, type HskLevel, type HskLevelFile, type HskRef, type HskWordJson } from './types';

export interface HskData {
  index: HskIndexFile;
  /** The level files loaded, in level order (all of them, or the ones asked for). */
  levels: HskLevelFile[];
}

export interface LoadOpts {
  /** Folder of the lists (default `${BASE_URL}hsk/v1/`). */
  base?: string;
  timeoutMs?: number;
}

/** Timeout of one fetch of the HSK files. */
export const TIMEOUT_MS = 8000;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const isLevel = (x: unknown): x is HskLevel => (HSK_LEVELS as readonly unknown[]).includes(x);

/** The index file, checked. Throws on anything malformed. */
export function parseHskIndex(x: unknown): HskIndexFile {
  if (!isObj(x)) throw new Error('HSK index: not an object');
  if (x.v !== 1) throw new Error(`HSK index: unknown version ${String(x.v)}`);
  if (!isStr(x.list) || typeof x.total !== 'number') throw new Error('HSK index: no list name or total');
  const levels = x.levels;
  if (!Array.isArray(levels) || levels.length !== HSK_LEVELS.length) throw new Error('HSK index: wrong levels');
  levels.forEach((l, i) => {
    if (!isObj(l) || l.level !== HSK_LEVELS[i] || !isStr(l.file) || !/^[\w-]+\.json$/.test(l.file) || typeof l.count !== 'number' || !(l.count >= 0)) {
      throw new Error(`HSK index: level ${i + 1} malformed`);
    }
  });
  const total = (levels as { count: number }[]).reduce((a, l) => a + l.count, 0);
  if (total !== x.total) throw new Error('HSK index: level counts do not add up');
  if (x.aliases != null && (!isObj(x.aliases) || !Object.values(x.aliases).every(isStr))) throw new Error('HSK index: aliases malformed');
  // Examples (plan 2026-12-04-hsk-examples D1, D10): copied when valid, dropped when malformed, never a reason to throw.
  const ex = x.x;
  const xs: HskExamplesIndex | undefined =
    isObj(ex) && isStr(ex.dir) && /^[\w-]+$/.test(ex.dir) && Number.isInteger(ex.chunk) && (ex.chunk as number) > 0
      ? { dir: ex.dir, chunk: ex.chunk as number, ...(ex.sample === true ? { sample: true } : {}) }
      : undefined;
  const src = isObj(x.source) ? x.source : {};
  const str = (v: unknown) => (isStr(v) ? v : '');
  return {
    v: 1,
    list: x.list,
    built: str(x.built),
    total: x.total,
    levels: (levels as HskIndexFile['levels']).map((l) => ({ level: l.level, file: l.file, count: l.count })),
    ...(x.aliases ? { aliases: { ...(x.aliases as Record<string, string>) } } : {}),
    ...(xs ? { x: xs } : {}),
    source: { name: str(src.name), url: str(src.url), licence: str(src.licence), attribution: str(src.attribution) },
  };
}

/** One level file, checked (every word has a numeric `n` and string `i` (v:…), `w`, `p`, `q`). Throws when malformed. */
export function parseHskLevel(x: unknown, level: HskLevel): HskLevelFile {
  if (!isObj(x)) throw new Error(`HSK ${level}: not an object`);
  if (x.v !== 1) throw new Error(`HSK ${level}: unknown version ${String(x.v)}`);
  if (x.level !== level) throw new Error(`HSK ${level}: the file is for level ${String(x.level)}`);
  if (!Array.isArray(x.w)) throw new Error(`HSK ${level}: no word list`);
  x.w.forEach((w, i) => {
    if (!isObj(w) || typeof w.n !== 'number' || !Number.isFinite(w.n) || !isStr(w.i) || !w.i.startsWith('v:') || !isStr(w.w) || !w.w || !isStr(w.p) || !isStr(w.q)) {
      throw new Error(`HSK ${level}: word ${i + 1} malformed`);
    }
  });
  return { v: 1, level, w: x.w as HskWordJson[] };
}

// ---------- fetching ----------

let injected: HskData | null | undefined;

/** Tests: lists to use instead of fetching (`null` = loading fails; `undefined` = fetch again). */
export function setHskDataForTests(d: HskData | null | undefined): void {
  injected = d;
}

/** Absolute URL of the lists folder, ending in `/`. Throws without a page. */
export function hskFolder(opts?: LoadOpts): string {
  if (typeof location === 'undefined') throw new Error('HSK lists: no page to load them from');
  const base = opts?.base ?? `${import.meta.env.BASE_URL}hsk/v1/`;
  return new URL(base.endsWith('/') ? base : base + '/', location.href).href;
}

/** GET a JSON file with a timeout. Throws on HTTP errors, a timeout or bad JSON. */
export async function getJson(url: string, timeoutMs: number = TIMEOUT_MS): Promise<unknown> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => ctl?.abort(), timeoutMs);
  try {
    const res = await fetch(url, ctl ? { signal: ctl.signal } : undefined);
    if (!res.ok) throw new Error(`HSK lists: HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new Error('HSK lists: timed out');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** The index file. Throws (no page, offline without a cached copy, malformed). */
export async function loadHskIndex(opts?: LoadOpts): Promise<HskIndexFile> {
  if (injected !== undefined) {
    if (!injected) throw new Error('HSK lists: unavailable (test)');
    return injected.index;
  }
  return parseHskIndex(await getJson(hskFolder(opts) + 'index.json', opts?.timeoutMs ?? TIMEOUT_MS));
}

/** Some level files of an index, in parallel, in level order; each must hold its index count. Throws on any failure. */
export async function loadHskLevels(index: HskIndexFile, levels: readonly HskLevel[] = HSK_LEVELS, opts?: LoadOpts): Promise<HskLevelFile[]> {
  const want = index.levels.filter((l) => levels.includes(l.level));
  if (injected !== undefined) {
    if (!injected) throw new Error('HSK lists: unavailable (test)');
    const have = injected.levels;
    return want.map((l) => {
      const f = have.find((x) => x.level === l.level);
      if (!f) throw new Error(`HSK ${l.level}: missing (test)`);
      return f;
    });
  }
  const base = hskFolder(opts);
  const ms = opts?.timeoutMs ?? TIMEOUT_MS;
  return Promise.all(
    want.map(async (l) => {
      const f = parseHskLevel(await getJson(base + l.file, ms), l.level);
      if (f.w.length !== l.count) throw new Error(`HSK ${l.level}: ${f.w.length} words, the index says ${l.count}`);
      return f;
    }),
  );
}

/** The index and level files (all, or `levels`). Throws on any failure; logs nothing (no words reach the device log). */
export async function loadHskData(opts?: LoadOpts & { levels?: readonly HskLevel[] }): Promise<HskData> {
  const index = await loadHskIndex(opts);
  return { index, levels: await loadHskLevels(index, opts?.levels, opts) };
}

// ---------- notes ----------

const NONE = Object.freeze([]) as unknown as never[];
const LABEL: Record<HskLevel, string> = { 1: 'HSK 1', 2: 'HSK 2', 3: 'HSK 3', 4: 'HSK 4', 5: 'HSK 5', 6: 'HSK 6', '7-9': 'HSK 7–9' };
const TAGS = Object.fromEntries(HSK_LEVELS.map((l) => [l, Object.freeze([LABEL[l]])])) as unknown as Record<HskLevel, string[]>;

/** Label of a level: 'HSK 1' … 'HSK 7–9'. */
export const levelLabel = (l: HskLevel): string => LABEL[l];

/** Order of an HSK word: after every workbook word (sheet index × 100000 + row). */
export const HSK_ORDER = 1e9;

const strs = (x: unknown): string[] | undefined => (Array.isArray(x) && x.length && x.every(isStr) ? (x as string[]) : undefined);

function wordNote(w: HskWordJson, level: HskLevel): Note {
  const pa = strs(w.pa);
  return {
    id: w.i,
    kind: 'vocab',
    hanzi: w.w,
    alts: NONE,
    pinyin: w.p,
    pinyinNum: w.q,
    ...(pa ? { altPinyin: pa } : {}),
    en: isStr(w.en) ? w.en : '',
    ...(isStr(w.fr) && w.fr ? { fr: w.fr } : {}),
    ...(isStr(w.fa) && w.fa ? { frAuto: w.fa } : {}),
    notes: NONE,
    tags: TAGS[level],
    refs: NONE,
    order: HSK_ORDER + w.n,
    studied: false,
    examples: NONE,
  };
}

function wordRef(w: HskWordJson, level: HskLevel, k: number): HskRef {
  const also = Array.isArray(w.also) ? w.also.filter(isLevel) : [];
  return { level, n: w.n, k, p: w.p, ...(isStr(w.pos) && w.pos ? { pos: w.pos } : {}), ...(also.length ? { also } : {}) };
}

// Per level file: its notes and refs, built once (a later level arriving keeps the earlier objects).
const built = new WeakMap<HskLevelFile, { notes: Note[]; refs: HskRef[] }>();

/** The notes and refs of one level file (memoised on the file object). `k` = position in the level, from 1. */
export function levelWords(f: HskLevelFile): { notes: Note[]; refs: HskRef[] } {
  let b = built.get(f);
  if (!b) {
    b = { notes: f.w.map((w) => wordNote(w, f.level)), refs: f.w.map((w, i) => wordRef(w, f.level, i + 1)) };
    built.set(f, b);
  }
  return b;
}

/** Every loaded word as a note (syllabus order), with its ref at the same position. */
export function hskWords(d: HskData): { notes: Note[]; refs: HskRef[] } {
  const notes: Note[] = [];
  const refs: HskRef[] = [];
  for (const l of HSK_LEVELS) {
    const f = d.levels.find((x) => x.level === l);
    if (!f) continue;
    const b = levelWords(f);
    for (let i = 0; i < b.notes.length; i++) {
      notes.push(b.notes[i]);
      refs.push(b.refs[i]);
    }
  }
  return { notes, refs };
}
