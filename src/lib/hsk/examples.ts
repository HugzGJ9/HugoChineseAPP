// Example sentences of the HSK words (plan .claude/plans/2026-12-04-hsk-examples.md, D1, D9, D10, WP2). Static files in
// `public/hsk/v1/<x.dir>/<level>_<c>.json`, built by scripts/build-hsk.mjs; a word at position `k` of its level sits in
// chunk `c = floor((k-1)/x.chunk)`. They are precached by the service worker (`**/*.json`), so they work offline.
//
// Nothing here is stored or synced: no IndexedDB row, no kv key, no sync file. Files are fetched on demand (a panel or
// card back asks for one word) and memoised per file for the session. A file that fails a check is refused whole; any
// failure gives `[]` and forgets that file, so the next open retries. Nothing is logged (devlog rule: no words or ids).
//
// Old apps never fetch `x/`, and the `index.json` field `x` is additive (parseHskIndex drops it when malformed, so the
// lists still load with examples off).
import { getJson, hskFolder, loadHskIndex, type LoadOpts } from './load';
import type { HskExample, HskExampleFile, HskExampleJson, HskLevel, HskRef } from './types';

/** Words per file when files are injected by tests (the index is not read then). */
const TEST_CHUNK = 200;

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

/** File name of the chunk that holds the word at position `k` (from 1) of `level`. */
export const exampleFile = (level: HskLevel, k: number, chunk: number): string => `${level}_${Math.floor((k - 1) / chunk)}.json`;

/** One example file, checked. Throws when anything is malformed (the caller refuses the whole file). */
export function parseHskExampleFile(x: unknown, level: HskLevel, c: number): HskExampleFile {
  const at = `HSK examples ${level}_${c}`;
  if (!isObj(x)) throw new Error(`${at}: not an object`);
  if (x.v !== 1) throw new Error(`${at}: unknown version ${String(x.v)}`);
  if (x.level !== level) throw new Error(`${at}: the file is for level ${String(x.level)}`);
  if (x.c !== c) throw new Error(`${at}: the file is chunk ${String(x.c)}`);
  if (!isObj(x.w)) throw new Error(`${at}: no word map`);
  const w: Record<string, HskExampleJson[]> = {};
  let i = 0;
  for (const [id, list] of Object.entries(x.w)) {
    i++;
    if (!id.startsWith('v:') || !Array.isArray(list)) throw new Error(`${at}: word ${i} malformed`);
    w[id] = list.map((s, j) => {
      if (!isObj(s) || !isText(s.z) || !isText(s.e) || !isText(s.f) || (s.p != null && typeof s.p !== 'string') || (s.t != null && !(typeof s.t === 'number' && Number.isFinite(s.t)))) {
        throw new Error(`${at}: word ${i} sentence ${j + 1} malformed`);
      }
      return { z: s.z, ...(isText(s.p) ? { p: s.p } : {}), e: s.e, f: s.f, ...(typeof s.t === 'number' ? { t: s.t } : {}) };
    });
  }
  return { v: 1, level, c, w };
}

const toExample = (s: HskExampleJson): HskExample => ({ zh: s.z, ...(s.p ? { py: s.p } : {}), en: s.e, fr: s.f, ...(s.t != null ? { t: s.t } : {}) });

// ---------- state ----------

/** Where the files are: `null` = examples off (the index has no valid `x`). */
type Where = { dir: string; chunk: number } | null;

type Loaded = Map<string, readonly HskExample[]>;

let injected: Record<string, unknown> | null | undefined;
/** Bumped by every reset, so a load started before it never writes into the new state. */
let gen = 0;
let whereP: Promise<Where> | null = null;
let where: Where | undefined;
const files = new Map<string, { p: Promise<Loaded>; done?: Loaded }>();

/**
 * Tests: example files by name (`1_0.json` → content, chunk 200, the index is not read); `null` = loading fails;
 * `undefined` = fetch again. Always forgets what was loaded.
 */
export function setHskExamplesForTests(f: Record<string, unknown> | null | undefined): void {
  injected = f;
  gen++;
  whereP = null;
  where = undefined;
  files.clear();
}

function getWhere(opts?: LoadOpts): Promise<Where> {
  if (injected !== undefined) return Promise.resolve((where = { dir: '', chunk: TEST_CHUNK }));
  if (!whereP) {
    const g = gen;
    const p: Promise<Where> = loadHskIndex(opts).then(
      (ix) => {
        const w: Where = ix.x ? { dir: ix.x.dir, chunk: ix.x.chunk } : null;
        if (g === gen) where = w;
        return w;
      },
      (e) => {
        if (g === gen && whereP === p) whereP = null; // forget a failure: the next open retries
        throw e;
      },
    );
    whereP = p;
  }
  return whereP;
}

async function fetchFile(w: NonNullable<Where>, name: string, level: HskLevel, c: number, opts?: LoadOpts): Promise<Loaded> {
  let raw: unknown;
  if (injected !== undefined) {
    if (!injected) throw new Error('HSK examples: unavailable (test)');
    if (!(name in injected)) throw new Error('HSK examples: missing (test)');
    raw = injected[name];
  } else {
    raw = await getJson(`${hskFolder(opts)}${w.dir}/${name}`, opts?.timeoutMs);
  }
  const f = parseHskExampleFile(raw, level, c);
  return new Map(Object.entries(f.w).map(([id, list]) => [id, Object.freeze(list.map(toExample))]));
}

function fileOf(w: NonNullable<Where>, ref: Pick<HskRef, 'level' | 'k'>): { name: string; c: number } | null {
  if (!Number.isInteger(ref.k) || ref.k < 1) return null;
  const c = Math.floor((ref.k - 1) / w.chunk);
  return { name: exampleFile(ref.level, ref.k, w.chunk), c };
}

const NONE: readonly HskExample[] = Object.freeze([]);

/**
 * The examples of an HSK word if its file is already loaded (or examples are off: `[]`); `undefined` when not known
 * yet. The same array is returned every time.
 */
export function peekHskExamples(id: string, ref: Pick<HskRef, 'level' | 'k'>): HskExample[] | undefined {
  if (injected !== undefined && where === undefined) where = { dir: '', chunk: TEST_CHUNK };
  if (where === undefined) return undefined;
  if (where === null) return NONE as HskExample[];
  const at = fileOf(where, ref);
  if (!at) return NONE as HskExample[];
  const done = files.get(at.name)?.done;
  return done ? ((done.get(id) ?? NONE) as HskExample[]) : undefined;
}

/** The examples of an HSK word (at most 2, display order). Never throws: any failure gives `[]`, retried next time. */
export async function loadHskExamples(id: string, ref: Pick<HskRef, 'level' | 'k'>, opts?: LoadOpts): Promise<HskExample[]> {
  try {
    const w = await getWhere(opts);
    if (!w) return NONE as HskExample[];
    const at = fileOf(w, ref);
    if (!at) return NONE as HskExample[];
    let e = files.get(at.name);
    if (!e) {
      const g = gen;
      const entry: { p: Promise<Loaded>; done?: Loaded } = { p: fetchFile(w, at.name, ref.level, at.c, opts) };
      entry.p.then(
        (m) => {
          if (g === gen) entry.done = m;
        },
        () => {
          if (files.get(at.name) === entry) files.delete(at.name); // forget a failure: the next open retries
        },
      );
      files.set(at.name, entry);
      e = entry;
    }
    const m = await e.p;
    return (m.get(id) ?? NONE) as HskExample[];
  } catch {
    return NONE as HskExample[];
  }
}
