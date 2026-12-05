// App state in memory, persisted to IndexedDB. Cards are always derived from notes + seeds + events.
// Full derivations reuse a per-word card memo (engine/memo.ts, kv `cardsMemo`, a device-only cache, STORE-2).
//
// HSK lists (plan 2026-12-02-hsk30-lists D5–D9, D12): `notes`/`noteMap` stay "the workbook list" (sync, import guard,
// PC copy, write-back, backups, strokes). `words`/`wordMap` = workbook notes (switch `wb` on) plus the HSK words not
// linked to one (hsk/book.ts): screens and the engine use these. Events and marks views are resolved over the word ids
// with the HSK link aliases plus the workbook renames (meta wins). Cards exist for workbook notes and for words with a
// review event or an engine mark (`studyNotes`, D8). Nothing HSK-specific is stored. The lists load with the database
// reads; HSK 7–9 (the largest file) is merged after `ready` (`hskPending`), so it never delays the first screen.
import { useRef, useSyncExternalStore } from 'react';
import {
  SHARED_PREFS,
  collectPrefs,
  db,
  deviceId,
  getSettings,
  kvGet,
  kvSet,
  monthKey,
  monthOf,
  newDeviceId,
  onDbVersionChange,
  onSharedPrefChange,
  pref,
  saveSettings,
  setPref,
  sharedPrefsChangedAt,
  uid,
  writePrefsSilently,
  type Settings,
} from './db';
import type { CardState, Grade, MarkKind, Note, PendingImport, ReviewEvent, StatusChange, StatusMark, VocabFile, WordStatus } from './types';
import { addDays, applyReview, cardId as cardIdOf, cardTypes, dayStart, deriveCards, noteOfCard, resolveEventCards, resolveMarkNotes } from './engine/schedule';
import { decodeMemo, deriveWithMemo, deriveWithMemoAsync, encodeMemo, memoEnv, yieldToMain, type CardMemo, type DeriveResult } from './engine/memo';
import { noteStatuses, sheetRows } from './status';
import { latestWrongMarks, WRONG_OFF, WRONG_ON } from './wrong';
import { resolveWorkbookSwitch, setWorkbookSwitch, workbookPref } from './features';
import { levelWords, loadHskData, loadHskIndex, loadHskLevels, type HskData } from './hsk/load';
import { buildBook, composeWords, studiedIds } from './hsk/book';
import { HSK_LEVELS, type HskBook, type HskIndexFile, type HskLevel, type HskLevelFile } from './hsk/types';
import type { ProgressKind, Role } from './account/types';

export type Lang = 'en' | 'fr';

export type VocabMeta = Omit<VocabFile, 'notes'>;

export interface SyncInfo {
  state: 'off' | 'idle' | 'running' | 'error';
  message?: string;
  last?: number;
  /** owner/name of the linked repository. */
  repo?: string;
  /** Problems with single files during the last sync (the rest of the sync went through). */
  warnings?: string[];
  /** The repository holds a word list from a newer app version: this one must be updated to read it. */
  updateNeeded?: boolean;
}

/** The OneDrive folder linked on a computer (File System Access). */
export interface FolderInfo {
  state: 'off' | 'ok' | 'permission' | 'missing' | 'error';
  name?: string;
  message?: string;
  /** Last time the Excel file was checked. */
  checked?: number;
  /** Last time the workbook copy was written. */
  written?: number;
  writeError?: string;
}

/** Microsoft sign-in. */
export interface MsInfo {
  state: 'off' | 'ok' | 'reconnect' | 'error';
  account?: string;
  message?: string;
}
/** The workbook on OneDrive. */
export interface ExcelInfo {
  state: 'off' | 'ok' | 'missing' | 'error';
  name?: string;
  path?: string;
  checked?: number;
  written?: number;
  pending?: number;
  waiting?: string;
  waitUntil?: number;
  stuck?: number;
  writeError?: string;
  message?: string;
  /** How long the last patch took (ms), to check the iPhone. */
  patchMs?: number;
}

/** The account on this device (plan 2026-12-05-accounts §6). */
export interface AccountInfo {
  /** off: no backend in this build · guest: nobody signed in here · in: signed in · out: session ended by itself (progress kept) */
  state: 'off' | 'guest' | 'in' | 'out';
  email?: string;
  provider?: 'apple' | 'google' | 'email';
  role?: Role;
  /** blocked: owner or device-id problem; `message` says what to do. */
  sync?: 'idle' | 'running' | 'error' | 'blocked';
  last?: number;
  message?: string;
  updateNeeded?: boolean;
}

export interface AppState {
  ready: boolean;
  device: string;
  notes: Note[];
  noteMap: Map<string, Note>;
  cards: Map<string, CardState>;
  events: ReviewEvent[];
  /** Status marks set by Hugo (every device), with renamed words resolved (aliases). */
  marks: StatusMark[];
  settings: Settings;
  meta: VocabMeta | null;
  lang: Lang;
  sync: SyncInfo;
  folder: FolderInfo;
  ms: MsInfo;
  excel: ExcelInfo;
  /** The account (account/), `off` when this build has none. */
  account: AccountInfo;
  /** Statuses an Excel edit changed, for the notice in Sheets. */
  excelChanges?: StatusChange[];
  /** An import held back because it looks broken; Hugo decides (see sources.ts). */
  pendingImport?: PendingImport;
  /** Another tab opened a newer version of the database: this tab's connection is closed and the app must reload. */
  needsReload?: boolean;
  /** The workbook switch of this device (features.ts, D9): his sheets, sync, Microsoft and the PC folder. */
  wb: boolean;
  /** What screens and the engine use: workbook notes (switch on), then the HSK words not linked to one. */
  words: Note[];
  wordMap: Map<string, Note>;
  /** The HSK words and their links to the workbook; null while not loaded or after a failure. */
  hsk: HskBook | null;
  /** 'off' before the lists are asked for; 'error' = some list could not load (Retry: reloadHsk). */
  hskState: 'off' | 'ok' | 'error';
  /** Levels still loading (HSK 7–9 arrives after the first screen). */
  hskPending: HskLevel[];
  /** Why the lists could not load (no words; logged in the device log). */
  hskError?: string;
  /** Bumped on every change, for memoised selectors. */
  rev: number;
}

let state: AppState = {
  ready: false,
  device: '',
  notes: [],
  noteMap: new Map(),
  cards: new Map(),
  events: [],
  marks: [],
  settings: {} as Settings,
  meta: null,
  lang: pref<Lang>('lang', 'en'),
  sync: { state: 'off' },
  folder: { state: 'off' },
  ms: { state: 'off' },
  excel: { state: 'off' },
  account: { state: 'off' },
  wb: false,
  words: [],
  wordMap: new Map(),
  hsk: null,
  hskState: 'off',
  hskPending: [],
  rev: 0,
};

const listeners = new Set<() => void>();
export function getState(): AppState {
  return state;
}
function set(patch: Partial<AppState>) {
  state = { ...state, ...patch, rev: state.rev + 1 };
  for (const l of listeners) l();
}
export function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
// Changes made on this device (reviews, undo, settings, a new import), for sync and the workbook copy.
const localListeners = new Set<() => void>();
export function onLocalChange(l: () => void): () => void {
  localListeners.add(l);
  return () => localListeners.delete(l);
}
export function notifyLocalChange() {
  for (const l of localListeners) l();
}
export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

/** `prev` when every picked field is the same object (===), else a new pick. Pure; `useAppPick` keeps the last one. */
export function pickState<K extends keyof AppState>(s: AppState, keys: K[], prev: Pick<AppState, K> | null): Pick<AppState, K> {
  if (prev && keys.every((k) => prev[k] === s[k])) return prev;
  const out = {} as Pick<AppState, K>;
  for (const k of keys) out[k] = s[k];
  return out;
}

/**
 * Some fields of the state: the screen re-renders only when one of them changes (plan 2026-11-26-boot-and-guards D6).
 * Screens use this or a narrow `useApp` selector, never `useApp((s) => s)` (a sync or Excel tick re-rendered them all).
 */
export function useAppPick<K extends keyof AppState>(...keys: K[]): Pick<AppState, K> {
  const last = useRef<Pick<AppState, K> | null>(null);
  return useSyncExternalStore(subscribe, () => (last.current = pickState(state, keys, last.current)));
}

function engineSettings(s: Settings) {
  return { retention: s.retention, spreadDays: s.spreadDays, recall: s.recall, listen: s.listen };
}

// ---------- card memo (engine/memo.ts) ----------
// A cache of derived cards per word, kept in memory and saved to kv `cardsMemo` a few seconds after a full derivation
// replayed something. Only init() and rebuild() produce it (plan boot-and-guards D3).

export interface CardStats {
  /** Words derived. */
  total: number;
  /** Words whose cards came from the memo. */
  cached: number;
  /** Words replayed through deriveCards. */
  replayed: number;
  /** No usable memo: every word was replayed. */
  full: boolean;
  /** How long the derivation took. */
  ms: number;
}

const MEMO_KEY = 'cardsMemo';
const MEMO_SAVE_MS = 3000;
let memo: CardMemo | null = null;
let stats: CardStats = { total: 0, cached: 0, replayed: 0, full: true, ms: 0 };
let memoTimer: ReturnType<typeof setTimeout> | undefined;
let memoPending = false;
let memoWatched = false;

/** Numbers of the last full derivation (start or rebuild). */
export function cardStats(): CardStats {
  return { ...stats };
}

/** Keep the memo of a full derivation, and queue a save when it differs from the one before. */
function keepMemo(prev: CardMemo | null, r: DeriveResult, total: number, ms: number) {
  memo = r.memo;
  stats = { total, cached: total - r.replayed, replayed: r.replayed, full: r.full, ms };
  if (r.replayed > 0 || (prev?.notes.size ?? 0) !== r.memo.notes.size) scheduleMemoSave();
}

function scheduleMemoSave() {
  memoPending = true;
  clearTimeout(memoTimer);
  memoTimer = setTimeout(() => void saveMemo(), MEMO_SAVE_MS);
  (memoTimer as unknown as { unref?: () => void }).unref?.();
}

async function saveMemo(): Promise<void> {
  clearTimeout(memoTimer);
  memoTimer = undefined;
  if (!memoPending) return;
  memoPending = false;
  // Closed for an upgrade by another tab, or deleted by "Erase everything": nothing to save into.
  if (!memo || !db.isOpen()) return;
  try {
    await kvSet(MEMO_KEY, encodeMemo(memo, Date.now()));
  } catch {
    // A failed save only costs a replay at the next start.
  }
}

/** Save the card memo now if a save is pending (the app is being hidden). */
export async function flushCardMemo(): Promise<void> {
  if (memoPending) await saveMemo();
}

function watchMemo() {
  if (memoWatched || typeof document === 'undefined') return;
  memoWatched = true;
  // iPhone: the app may be suspended once hidden; save a pending memo first.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushCardMemo();
  });
}

function rebuild(notes: Note[], events: ReviewEvent[], seeds: Record<string, number>, settings: Settings, marks: StatusMark[]): Map<string, CardState> {
  const t0 = performance.now();
  const prev = memo;
  const r = deriveWithMemo(notes, events, seeds, engineSettings(settings), marks, prev);
  keepMemo(prev, r, notes.length, performance.now() - t0);
  return new Map(r.cards.map((c) => [c.id, c]));
}

// Every stored event, as stored (raw card ids). `state.events` is a view of it with renamed words resolved (aliases);
// the stored rows and the uploaded files keep the raw events, so events are never rewritten.
let raw: ReviewEvent[] = [];
// The same for status marks (raw note ids).
let rawMarks: StatusMark[] = [];
// Bumped on every in-memory change, so a reload that read the database before it does not overwrite it.
let gen = 0;

// ---------- words: workbook notes and HSK lists ----------

/** One composition of the words: what the views and the engine resolve against. */
interface Words {
  hsk: HskBook | null;
  words: Note[];
  wordMap: Map<string, Note>;
  /** HSK link aliases plus the workbook renames (meta wins). */
  aliases: Record<string, string>;
  /** Ids of `words`. */
  ids: Set<string>;
  /** Ids of the workbook notes among them (none with the switch off): they always have cards. */
  wbIds: Set<string>;
}

// The HSK levels loaded so far (never stored), and the composition the current state was built from.
let hskData: HskData | null = null;
let ctx: Words = { hsk: null, words: [], wordMap: new Map(), aliases: {}, ids: new Set(), wbIds: new Set() };

/** Levels merged after `ready` (the largest file); the others load with the database reads. */
const LATE_LEVELS: readonly HskLevel[] = ['7-9'];
const EARLY_LEVELS: readonly HskLevel[] = HSK_LEVELS.filter((l) => !LATE_LEVELS.includes(l));

function compose(notes: Note[], meta: VocabMeta | null, wb: boolean): Words {
  const hsk = buildBook(hskData, wb ? notes : [], meta?.aliases);
  const words = composeWords(wb, notes, hsk);
  return {
    hsk,
    words,
    wordMap: new Map(words.map((n) => [n.id, n])),
    aliases: { ...(hsk?.aliases ?? {}), ...(meta?.aliases ?? {}) },
    ids: new Set(words.map((n) => n.id)),
    wbIds: wb ? new Set(notes.map((n) => n.id)) : new Set(),
  };
}

/** The state fields of a composition; it becomes the current one (call right before `set`). */
function wordFields(c: Words): Pick<AppState, 'hsk' | 'words' | 'wordMap'> {
  ctx = c;
  return { hsk: c.hsk, words: c.words, wordMap: c.wordMap };
}

function eventsView(events: ReviewEvent[], c: Words): ReviewEvent[] {
  if (!Object.keys(c.aliases).length) return events;
  return resolveEventCards(events, c.aliases, c.ids);
}

function marksView(marks: StatusMark[], c: Words): StatusMark[] {
  if (!Object.keys(c.aliases).length || !marks.length) return marks;
  return resolveMarkNotes(marks, c.aliases, c.ids);
}

/** Words that get cards (D8): workbook notes, plus words with a review event or an engine mark. */
function study(c: Words, events: ReviewEvent[], marks: StatusMark[]): Note[] {
  const touched = studiedIds(events, marks);
  return c.words.filter((n) => c.wbIds.has(n.id) || touched.has(n.id));
}

function cardsOf(c: Words, events: ReviewEvent[], marks: StatusMark[], meta: VocabMeta | null, settings: Settings): Map<string, CardState> {
  return rebuild(study(c, events, marks), events, meta?.seeds ?? {}, settings, marks);
}

function hskMeasure(name: string, start: number, detail: Record<string, unknown>) {
  try {
    performance.measure(name, { start, end: performance.now(), detail });
  } catch {
    // no User Timing here
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Load the lists: the index, then the early levels (awaited by init) and the late ones (merged after ready). */
function startHskLoad(): { early: Promise<HskData>; late: Promise<HskLevelFile[]>; t0: number } {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const index: Promise<HskIndexFile> = loadHskIndex();
  const early = index.then(async (ix) => {
    const levels = await loadHskLevels(ix, EARLY_LEVELS);
    // The words of each level are built while the database is still being read, a level per task.
    for (const f of levels) {
      await yieldToMain();
      levelWords(f);
    }
    return { index: ix, levels };
  });
  const late = index.then((ix) => loadHskLevels(ix, LATE_LEVELS));
  // Awaited later (after ready): not an unhandled rejection meanwhile.
  late.catch(() => undefined);
  early.catch(() => undefined);
  return { early, late, t0 };
}

let hskLate: Promise<void> = Promise.resolve();

/** Settles once the levels still loading are merged (or failed). For tests and checks. */
export function whenHskLoaded(): Promise<void> {
  return hskLate;
}

/** The same views: same events (or marks) in the same order, each resolved to the same card (note). */
function sameEventView(a: ReviewEvent[], b: ReviewEvent[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && (a[i].id !== b[i].id || a[i].card !== b[i].card)) return false;
  return true;
}

function sameMarkView(a: StatusMark[], b: StatusMark[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && (a[i].id !== b[i].id || a[i].note !== b[i].note)) return false;
  return true;
}

/**
 * The cards of a new composition `c` whose views equal the current ones, without a full derivation: when every word that
 * has cards now keeps its note object in the new scope, its cards stand (deriveCards is per word and pure), and only the
 * words new to the scope are derived (an HSK 7–9 word with reviews). Same order as a full derivation. Null otherwise.
 * Call before `wordFields(c)` (it reads the current composition).
 */
function extendCards(c: Words, events: ReviewEvent[], marks: StatusMark[]): Map<string, CardState> | null {
  // The views are the current ones (viewsAndCards): the same words are touched.
  const touched = studiedIds(events, marks);
  const before = ctx.words.filter((n) => ctx.wbIds.has(n.id) || touched.has(n.id));
  const after = c.words.filter((n) => c.wbIds.has(n.id) || touched.has(n.id));
  const kept = new Set(before);
  const inAfter = new Set(after);
  if (!before.every((n) => inAfter.has(n))) return null;
  if (before.length === after.length) return state.cards;
  const byNote = new Map<string, CardState[]>();
  for (const card of state.cards.values()) {
    const l = byNote.get(card.note);
    if (l) l.push(card);
    else byNote.set(card.note, [card]);
  }
  const extra = after.filter((n) => !kept.has(n));
  const fresh = new Map<string, CardState[]>();
  for (const card of deriveCards(extra, events, state.meta?.seeds ?? {}, engineSettings(state.settings), marks)) {
    const l = fresh.get(card.note);
    if (l) l.push(card);
    else fresh.set(card.note, [card]);
  }
  const out = new Map<string, CardState>();
  for (const n of after) for (const card of (kept.has(n) ? byNote.get(n.id) : fresh.get(n.id)) ?? []) out.set(card.id, card);
  return out;
}

/** Views and cards of a new composition `c` (the HSK lists changed); the current views and cards when they stand. */
function viewsAndCards(c: Words): Pick<AppState, 'events' | 'marks' | 'cards'> {
  const events = eventsView(raw, c);
  const marks = marksView(rawMarks, c);
  if (sameEventView(state.events, events) && sameMarkView(state.marks, marks)) {
    const cards = extendCards(c, state.events, state.marks);
    if (cards) return { events: state.events, marks: state.marks, cards };
  }
  return { events, marks, cards: cardsOf(c, events, marks, state.meta, state.settings) };
}

/** Words, views and cards composed again from memory (the HSK lists changed). */
function recompose(extra: Partial<AppState> = {}): void {
  const c = compose(state.notes, state.meta, state.wb);
  const vc = viewsAndCards(c);
  set({ ...wordFields(c), ...vc, ...extra });
}

/** After the next frame is drawn (a yield where there is no frame to wait for). */
function afterPaint(): Promise<void> {
  if (typeof requestAnimationFrame === 'undefined' || typeof document === 'undefined' || document.visibilityState !== 'visible') return yieldToMain();
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setTimeout(resolve, 0);
    };
    // rAF does not run in a hidden or throttled page.
    const timer = setTimeout(go, 100);
    requestAnimationFrame(go);
  });
}

/**
 * The late levels merged after `ready`, in tasks of their own after the first screen is drawn (plan "Size and speed
 * budget"): build the new words, then link and compose, then the views and cards, then show. When the store changed in
 * between, the last step composes again from what is in memory.
 */
async function mergeLate(late: Promise<HskLevelFile[]>, t0: number): Promise<void> {
  let levels: HskLevelFile[];
  try {
    levels = await late;
  } catch (e) {
    if (state.hskState !== 'error') set({ hskState: 'error', hskPending: [], hskError: errText(e) });
    return;
  }
  const base = hskData;
  if (!base) return;
  await afterPaint();
  for (const f of levels) {
    levelWords(f);
    await yieldToMain();
  }
  if (hskData !== base) return;
  const merged: HskData = { index: base.index, levels: [...base.levels, ...levels] };
  hskData = merged;
  const g = gen;
  const { notes, meta, wb, settings } = state;
  const unchanged = () => hskData === merged && g === gen && notes === state.notes && meta === state.meta && wb === state.wb && settings === state.settings;
  const c = compose(notes, meta, wb);
  await yieldToMain();
  if (hskData !== merged) return;
  if (!unchanged()) return finishLate(t0);
  const vc = viewsAndCards(c);
  await yieldToMain();
  if (hskData !== merged) return;
  if (!unchanged()) return finishLate(t0);
  set({ ...wordFields(c), ...vc, hskPending: [] });
  hskMeasure('hz:hsk:all', t0, { words: state.hsk?.notes.length ?? 0, linked: state.hsk?.link.size ?? 0 });
}

function finishLate(t0: number): void {
  recompose({ hskPending: [] });
  hskMeasure('hz:hsk:all', t0, { words: state.hsk?.notes.length ?? 0, linked: state.hsk?.link.size ?? 0 });
}

/** Load the lists again (Retry after "The HSK lists couldn't load"). */
export async function reloadHsk(): Promise<void> {
  const t0 = performance.now();
  set({ hskState: 'off', hskPending: [...HSK_LEVELS], hskError: undefined });
  let data: HskData;
  try {
    data = await loadHskData();
  } catch (e) {
    set({ hskState: 'error', hskPending: [], hskError: errText(e) });
    return;
  }
  hskData = data;
  recompose({ hskState: 'ok', hskPending: [] });
  hskMeasure('hz:hsk', t0, { words: state.hsk?.notes.length ?? 0, retry: true });
}

// Fresh cards of words without stored cards (a word sent to reviews from Sheets or Cards), per words and settings.
let freshCards: { words: Note[]; settings: Settings; map: Map<string, CardState | undefined> } | null = null;

/** A card's state: the stored one, or a fresh derived one for a word that has no cards yet (D8). */
export function cardFor(cardId: string): CardState | undefined {
  const c = state.cards.get(cardId);
  if (c) return c;
  if (!freshCards || freshCards.words !== state.words || freshCards.settings !== state.settings) {
    freshCards = { words: state.words, settings: state.settings, map: new Map() };
  }
  if (freshCards.map.has(cardId)) return freshCards.map.get(cardId);
  const note = state.wordMap.get(noteOfCard(cardId));
  const out = note ? deriveCards([note], [], {}, engineSettings(state.settings), []).find((x) => x.id === cardId) : undefined;
  freshCards.map.set(cardId, out);
  return out;
}

// ---------- status marks in the database ----------
// One kv row per device and month: `marks:<device>:<YYYY-MM>` → StatusMark[] (device ids contain no ':').
// The upload queue is kv.marksDirty (month → stamp), apart from kv.dirty so older app versions never touch it.

const MARKS_PREFIX = 'marks:';
const markKey = (device: string, month: string) => `${MARKS_PREFIX}${device}:${month}`;

function parseMarkKey(k: string): { device: string; month: string } | null {
  const m = /^marks:([^:]+):(\d{4}-\d{2})$/.exec(k);
  return m ? { device: m[1], month: m[2] } : null;
}

/** Every stored mark, stamped with the device and month of the row it is stored in. */
async function loadMarks(): Promise<StatusMark[]> {
  const rows = await db.kv.where('k').startsWith(MARKS_PREFIX).toArray();
  const out: StatusMark[] = [];
  for (const row of rows) {
    const key = parseMarkKey(row.k);
    if (!key || !Array.isArray(row.v)) continue;
    for (const m of row.v as StatusMark[]) out.push({ ...m, dev: key.device, mo: key.month });
  }
  return out;
}

async function markRow(device: string, month: string): Promise<StatusMark[]> {
  const v = await kvGet<StatusMark[] | null>(markKey(device, month), null);
  return Array.isArray(v) ? v : [];
}

// ---------- other tabs ----------
// Tabs of this app share the database. After a write, a tab tells the others, which reload from the database.

let channel: BroadcastChannel | null = null;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;

function openChannel() {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel('hz');
  channel.onmessage = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => void reloadFromDb().catch(() => undefined), 300);
  };
  (channel as unknown as { unref?: () => void }).unref?.();
}

function broadcast(what: 'review' | 'undo' | 'mark' | 'merge' | 'vocab' | 'settings' | 'pending' | 'device') {
  try {
    channel?.postMessage({ what });
  } catch {
    // channel closed
  }
}

/** Read everything again from the database (another tab changed it). */
export async function reloadFromDb(): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    const g = gen;
    const [device, settings, notes, events, meta, pendingImport, marks] = await Promise.all([
      deviceId(),
      getSettings(),
      db.notes.orderBy('order').toArray(),
      db.events.toArray(),
      kvGet<VocabMeta | null>('vocabMeta', null),
      kvGet<PendingImport | null>('pendingImport', null),
      loadMarks(),
    ]);
    if (g !== gen) continue; // this tab changed something meanwhile: read again
    raw = events;
    rawMarks = marks;
    const c = compose(notes, meta, state.wb);
    const view = eventsView(events, c);
    const mview = marksView(marks, c);
    const cards = cardsOf(c, view, mview, meta, settings);
    set({
      device,
      settings,
      notes,
      noteMap: new Map(notes.map((n) => [n.id, n])),
      ...wordFields(c),
      events: view,
      marks: mview,
      meta,
      pendingImport: pendingImport ?? undefined,
      cards,
      // localStorage is shared by the tabs: another tab may have changed the language.
      lang: langPref(state.lang),
    });
    return;
  }
}

// ---------- start-up ----------

/**
 * One-time repair of the month bug: events used to be grouped by month in the reader's time zone, so reviews near a month
 * boundary could be deleted by a merge. Own events are frozen to their current month; the review logs of other devices are
 * read again at the next sync (their known blob ids are forgotten), which restores anything deleted.
 */
async function migrateMonths(me: string): Promise<void> {
  if (await kvGet<boolean>('migr.mo', false)) return;
  await db.transaction('rw', db.events, db.kv, async () => {
    const own = await db.events.where('dev').equals(me).toArray();
    const stamp = own.filter((e) => !e.mo).map((e) => ({ ...e, mo: monthKey(e.t) }));
    if (stamp.length) await db.events.bulkPut(stamp);
    const shas = await kvGet<Record<string, string>>('syncShas', {});
    for (const path of Object.keys(shas)) {
      const m = /^events\/([^/]+)\//.exec(path);
      if (m && m[1] !== me) delete shas[path];
    }
    await kvSet('syncShas', shas);
    await kvSet('migr.mo', true);
  });
}

export async function init(): Promise<void> {
  // The lists are fetched while the database is read.
  const load = startHskLoad();
  const me = await deviceId();
  await migrateMonths(me);
  const [settings, notes, events, meta, pendingImport, marks, memoRow, wb, early] = await Promise.all([
    getSettings(),
    db.notes.orderBy('order').toArray(),
    db.events.toArray(),
    kvGet<VocabMeta | null>('vocabMeta', null),
    kvGet<PendingImport | null>('pendingImport', null),
    loadMarks(),
    kvGet<unknown>(MEMO_KEY, null),
    resolveWorkbookSwitch(),
    load.early.then(
      (d): HskData | Error => d,
      (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
    ),
  ]);
  raw = events;
  rawMarks = marks;
  const g = ++gen;
  hskData = early instanceof Error ? null : early;
  const hskFields: Pick<AppState, 'hskState' | 'hskPending' | 'hskError'> =
    early instanceof Error ? { hskState: 'error', hskPending: [], hskError: early.message } : { hskState: 'ok', hskPending: [...LATE_LEVELS], hskError: undefined };
  // The HSK words were built level by level as the files came (startHskLoad); here they are linked and composed in a task
  // of their own, and the views and cards in the next (no long task at start-up, plan "Size and speed budget").
  await yieldToMain();
  let c = compose(notes, meta, wb);
  if (hskData) hskMeasure('hz:hsk', load.t0, { words: c.hsk?.notes.length ?? 0, linked: c.hsk?.link.size ?? 0 });
  if (hskData) await yieldToMain();
  let view = eventsView(events, c);
  let mview = marksView(marks, c);
  const seeds = meta?.seeds ?? {};
  const es = engineSettings(settings);
  const prev = decodeMemo(memoRow, memoEnv(es));
  // Words whose cards match their memo entry are not replayed; a full replay runs in slices (D5).
  const t0 = performance.now();
  let scope = study(c, view, mview);
  const r = await deriveWithMemoAsync(scope, view, seeds, es, mview, prev);
  const t1 = performance.now();
  keepMemo(prev, r, scope.length, t1 - t0);
  const detail = { total: stats.total, cached: stats.cached, replayed: stats.replayed, full: stats.full };
  let cards = new Map(r.cards.map((x) => [x.id, x]));
  if (g !== gen) {
    // Guard: nothing should change the store before `ready`; if something did, derive again from what is in memory.
    c = compose(notes, meta, wb);
    view = eventsView(raw, c);
    mview = marksView(rawMarks, c);
    scope = study(c, view, mview);
    cards = rebuild(scope, view, seeds, settings, mview);
  }
  try {
    performance.measure('hz:cards', { start: t0, end: t1, detail });
  } catch {
    // no User Timing here
  }
  // The first render gets a task of its own.
  await yieldToMain();
  // Shared preferences saved in the settings (from sync) take over, unless one was changed here after them.
  applySharedPrefs(settings);
  set({
    ready: true,
    device: me,
    settings,
    notes,
    noteMap: new Map(notes.map((n) => [n.id, n])),
    wb,
    ...wordFields(c),
    ...hskFields,
    events: view,
    marks: mview,
    meta,
    cards,
    pendingImport: pendingImport ?? undefined,
    lang: langPref(state.lang),
  });
  if (hskData) hskLate = mergeLate(load.late, load.t0);
  openChannel();
  watchSharedPrefs();
  watchMemo();
  onDbVersionChange(() => set({ needsReload: true }));
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) navigator.storage.persist().catch(() => undefined);
}

// ---------- shared preferences (meaning language, Quick filters) ----------
// Changed here: saved into Settings.prefs after a pause, which bumps updatedAt and queues settings.json for upload.
// Arrived from sync (or present at start-up): written to localStorage without echo. Nothing is pushed at start-up,
// so a device that was off for a while never overwrites newer settings.

const PREFS_DEBOUNCE_MS = 1500;
let prefsTimer: ReturnType<typeof setTimeout> | undefined;
let prefsWatched = false;

function langPref(fallback: Lang): Lang {
  const l = pref<string>('lang', fallback);
  return l === 'fr' || l === 'en' ? l : fallback;
}

function sharedOnly(p: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(p).filter(([k]) => SHARED_PREFS.includes(k)));
}

/** Write the shared preferences of these settings to localStorage, unless one was changed here after them. */
function applySharedPrefs(s: Partial<Settings>): boolean {
  const p = s.prefs;
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  if (sharedPrefsChangedAt() > (s.updatedAt ?? 0)) return false;
  return writePrefsSilently(sharedOnly(p)) > 0;
}

async function flushSharedPrefs(): Promise<void> {
  clearTimeout(prefsTimer);
  prefsTimer = undefined;
  // Every shared key is read again: a change missed because the app closed early is carried by this one.
  await updateSettings({ prefs: collectPrefs('shared') });
}

function watchSharedPrefs() {
  if (prefsWatched) return;
  prefsWatched = true;
  onSharedPrefChange(() => {
    clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => void flushSharedPrefs().catch(() => undefined), PREFS_DEBOUNCE_MS);
  });
  if (typeof document !== 'undefined') {
    // The app is being hidden (iPhone: swiped away): save a pending change now.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && prefsTimer) void flushSharedPrefs().catch(() => undefined);
    });
  }
}

/** Read the language again from localStorage (after a restore wrote preferences). */
export function reloadPrefs(): void {
  const lang = langPref(state.lang);
  if (lang !== state.lang) set({ lang });
}

/** Effective status per note, from what is in memory. */
function currentStatuses(notes: Note[], marks: StatusMark[], meta: VocabMeta | null): Map<string, WordStatus> {
  return noteStatuses(sheetRows(notes, marks, meta?.colourSince));
}

/**
 * Notes present before and after a list change whose effective status it changed (an Excel edit, here or on another
 * device). Added to `excelChanges`: a note already listed keeps its first `from`, and drops out once it is back to it.
 */
function statusChanges(before: Map<string, WordStatus>, after: Map<string, WordStatus>, noteMap: Map<string, Note>): StatusChange[] {
  const out: StatusChange[] = [];
  for (const [id, to] of after) {
    const from = before.get(id);
    if (from != null && from !== to) out.push({ note: id, hanzi: noteMap.get(id)?.hanzi ?? '', from, to });
  }
  return out;
}

function addExcelChanges(changes: StatusChange[]): StatusChange[] | undefined {
  const list = [...(state.excelChanges ?? [])];
  for (const c of changes) {
    const i = list.findIndex((x) => x.note === c.note);
    if (i < 0) list.push(c);
    else if (list[i].from === c.to) list.splice(i, 1);
    else list[i] = { ...list[i], hanzi: c.hanzi, to: c.to };
  }
  return list.length ? list : undefined;
}

/**
 * Replace the word list with a fresh import (from Excel), or with the shared list from sync (`exactSeeds`).
 * Returns the effective statuses the new list changed (none for the first list); they are also added to `excelChanges`.
 */
export async function setVocab(vf: VocabFile, exactSeeds = false): Promise<StatusChange[]> {
  const before = state.meta && state.notes.length ? currentStatuses(state.notes, state.marks, state.meta) : null;
  const { notes, ...meta } = vf;
  // Keep the seed times already known on this device; the shared list from sync is taken as is, so every device agrees.
  meta.seeds = exactSeeds ? { ...vf.seeds } : { ...vf.seeds, ...pickOlder(state.meta?.seeds ?? {}, vf.seeds) };
  // Renames accumulate. A list written by an older app version has no aliases: keep the ones known here.
  const aliases = { ...(state.meta?.aliases ?? {}), ...(vf.aliases ?? {}) };
  if (Object.keys(aliases).length) meta.aliases = aliases;
  else delete meta.aliases;
  // Row colour times: a list written by an older app version has none, keep the ones known here.
  const colourSince = vf.colourSince ?? state.meta?.colourSince;
  if (colourSince) meta.colourSince = colourSince;
  else delete meta.colourSince;
  await db.transaction('rw', db.notes, db.kv, async () => {
    await db.notes.clear();
    await db.notes.bulkPut(notes);
    await kvSet('vocabMeta', meta);
  });
  gen++;
  // A word list on a device whose switch was never set: it now holds workbook data, so the switch comes on (D9), as it
  // would at the next start. A switch turned off stays off.
  let wb = state.wb;
  if (!wb && workbookPref() === null) {
    setWorkbookSwitch(true, { reload: false });
    wb = true;
  }
  const c = compose(notes, meta, wb);
  const events = eventsView(raw, c);
  const marks = marksView(rawMarks, c);
  const cards = cardsOf(c, events, marks, meta, state.settings);
  const noteMap = new Map(notes.map((n) => [n.id, n]));
  const changes = before ? statusChanges(before, currentStatuses(notes, marks, meta), noteMap) : [];
  set({ notes, noteMap, meta, wb, ...wordFields(c), events, marks, cards, ...(changes.length ? { excelChanges: addExcelChanges(changes) } : {}) });
  broadcast('vocab');
  return changes;
}

/** Hold (or drop, with no argument) an import that looks broken, until Hugo decides. Kept across restarts. */
export async function setPendingImport(p?: PendingImport): Promise<void> {
  gen++;
  set({ pendingImport: p });
  if (p) await kvSet('pendingImport', p);
  else await db.kv.delete('pendingImport');
  broadcast('pending');
}

function pickOlder(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(a)) if (b[k] == null || v < b[k]) out[k] = v;
  return out;
}

export async function updateSettings(patch: Partial<Settings>, fromSync = false): Promise<void> {
  const settings = await saveSettings(patch, fromSync);
  const engineChanged = ['retention', 'spreadDays', 'recall', 'listen'].some((k) => k in patch);
  // Shared preferences from another device: into localStorage, without echo.
  const prefsChanged = fromSync && applySharedPrefs(patch);
  gen++;
  set({
    settings,
    ...(engineChanged ? { cards: cardsOf(ctx, state.events, state.marks, state.meta, settings) } : {}),
    ...(prefsChanged ? { lang: langPref(state.lang) } : {}),
  });
  broadcast('settings');
  if (!fromSync) notifyLocalChange();
}

/** Meaning language. A shared preference: setPref queues it for settings.json. */
export function setLang(lang: Lang) {
  setPref('lang', lang);
  set({ lang });
}

export function setSync(sync: Partial<SyncInfo>) {
  set({ sync: { ...state.sync, ...sync } });
}

export function setFolder(folder: Partial<FolderInfo>, replace = false) {
  set({ folder: replace ? ({ state: 'off', ...folder } as FolderInfo) : { ...state.folder, ...folder } });
}

export function setMs(p: Partial<MsInfo>, replace = false) {
  set({ ms: replace ? ({ state: 'off', ...p } as MsInfo) : { ...state.ms, ...p } });
}

export function setAccount(p: Partial<AccountInfo>, replace = false) {
  set({ account: replace ? ({ state: 'off', ...p } as AccountInfo) : { ...state.account, ...p } });
}

export function setExcel(p: Partial<ExcelInfo>, replace = false) {
  set({ excel: replace ? ({ state: 'off', ...p } as ExcelInfo) : { ...state.excel, ...p } });
}

export function clearExcelChanges() {
  set({ excelChanges: undefined });
}

// Months of this device's review log changed since the last upload: month → stamp of the last change.
// The stamp never goes backwards (clock changes), and stays close to Date.now() for older app versions in other tabs.
// Call inside a transaction that covers db.kv.
// The status marks use the same scheme with kv.marksDirty, sharing the one dirtyStamp.
// The account has its own queues (kv acctDirty / acctMarksDirty, plan 2026-12-05-accounts D5), bumped here in the same
// transaction and cleared only by the account push. Older app versions bump only `dirty`/`marksDirty` (boot recheck).
const ACCT_QUEUE = { dirty: 'acctDirty', marksDirty: 'acctMarksDirty' } as const;
const acctQueueKey = (kind: ProgressKind) => (kind === 'events' ? ACCT_QUEUE.dirty : ACCT_QUEUE.marksDirty);

async function bumpDirty(key: 'dirty' | 'marksDirty', month: string) {
  const dirty = await kvGet<Record<string, number>>(key, {});
  const acct = await kvGet<Record<string, number>>(ACCT_QUEUE[key], {});
  const last = await kvGet<number>('dirtyStamp', 0);
  const stamp = Math.max(Date.now(), last + 1, (dirty[month] ?? 0) + 1);
  dirty[month] = stamp;
  acct[month] = stamp;
  await kvSet(key, dirty);
  await kvSet(ACCT_QUEUE[key], acct);
  await kvSet('dirtyStamp', stamp);
}
const markDirty = (month: string) => bumpDirty('dirty', month);
const markMarksDirty = (month: string) => bumpDirty('marksDirty', month);

async function clearDirtyKey(key: 'dirty' | 'marksDirty' | 'acctDirty' | 'acctMarksDirty', month: string, stamp: number): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    const dirty = await kvGet<Record<string, number>>(key, {});
    if ((dirty[month] ?? 0) <= stamp) delete dirty[month];
    await kvSet(key, dirty);
  });
}

export async function dirtyMonths(): Promise<Record<string, number>> {
  return { ...(await kvGet<Record<string, number>>('dirty', {})) };
}

/** Forget a month once uploaded, unless it changed again after `stamp`. */
export function clearDirty(month: string, stamp: number): Promise<void> {
  return clearDirtyKey('dirty', month, stamp);
}

/** Months of this device's status marks changed since the last upload: month → stamp. */
export async function dirtyMarkMonths(): Promise<Record<string, number>> {
  return { ...(await kvGet<Record<string, number>>('marksDirty', {})) };
}

export function clearMarkDirty(month: string, stamp: number): Promise<void> {
  return clearDirtyKey('marksDirty', month, stamp);
}

/** Months of this device's reviews (`events`) or marks queued for the account: month → stamp (D5). */
export async function dirtyAcctMonths(kind: ProgressKind): Promise<Record<string, number>> {
  return { ...(await kvGet<Record<string, number>>(acctQueueKey(kind), {})) };
}

/** Forget an account month once pushed, unless it changed again after `stamp`. */
export function clearAcctDirty(kind: ProgressKind, month: string, stamp: number): Promise<void> {
  return clearDirtyKey(acctQueueKey(kind), month, stamp);
}

/** Queue months for the account push (a first sign-in, the boot recheck); the push skips unchanged ones. */
export async function queueAcctMonths(kind: ProgressKind, months: string[]): Promise<void> {
  if (!months.length) return;
  await db.transaction('rw', db.kv, async () => {
    const key = acctQueueKey(kind);
    const queue = await kvGet<Record<string, number>>(key, {});
    const stamp = Math.max(Date.now(), (await kvGet<number>('dirtyStamp', 0)) + 1);
    for (const m of months) if (/^\d{4}-\d{2}$/.test(m)) queue[m] = Math.max(stamp, (queue[m] ?? 0) + 1);
    await kvSet(key, queue);
    await kvSet('dirtyStamp', stamp);
  });
}

/** Months this device holds own reviews (`events`) or marks for. */
export async function ownMonths(kind: ProgressKind): Promise<string[]> {
  const me = state.device;
  if (kind === 'events') {
    const events = await db.events.where('dev').equals(me).toArray();
    return [...new Set(events.map((e) => monthOf(e)))].sort();
  }
  const prefix = `${MARKS_PREFIX}${me}:`;
  const rows = await db.kv.where('k').startsWith(prefix).toArray();
  return rows.filter((r) => Array.isArray(r.v) && r.v.length > 0).map((r) => r.k.slice(prefix.length)).filter((m) => /^\d{4}-\d{2}$/.test(m)).sort();
}

/** Every stored row of other devices, grouped by device and month (the account's fill, D6). */
export async function foreignMonths(): Promise<{ events: Map<string, ReviewEvent[]>; marks: Map<string, StatusMark[]> }> {
  const me = state.device;
  const events = new Map<string, ReviewEvent[]>();
  for (const e of await db.events.toArray()) {
    if (!e.dev || e.dev === me) continue;
    const k = `${e.dev}/${monthOf(e)}`;
    const l = events.get(k);
    if (l) l.push(e);
    else events.set(k, [e]);
  }
  const marks = new Map<string, StatusMark[]>();
  for (const row of await db.kv.where('k').startsWith(MARKS_PREFIX).toArray()) {
    const key = parseMarkKey(row.k);
    if (!key || key.device === me || !Array.isArray(row.v) || !row.v.length) continue;
    marks.set(`${key.device}/${key.month}`, (row.v as StatusMark[]).map((m) => ({ ...m, dev: key.device, mo: key.month })));
  }
  return { events, marks };
}

/** Record one review on this device and update the card at once. The card memo is left alone (memo D3). */
export async function recordReview(cardId: string, r: Grade, mode: string, durationMs: number, t = Date.now()): Promise<ReviewEvent> {
  const ev: ReviewEvent = { id: uid(), card: cardId, r, t, d: Math.round(durationMs), m: mode, dev: state.device, mo: monthKey(t) };
  // The event and its dirty month are saved together: a review is never stored without being queued for upload.
  await db.transaction('rw', db.events, db.kv, async () => {
    await db.events.put(ev);
    await markDirty(ev.mo!);
  });
  gen++;
  raw = [...raw, ev];
  // In the view, a card id of a renamed or linked word (an HSK id) points at the word shown; the stored event keeps it.
  const view = eventsView([ev], ctx)[0];
  const events = [...state.events, view];
  const cards = new Map(state.cards);
  const prev = cards.get(view.card);
  if (prev) {
    const next = applyReview(prev, ev, state.settings.retention);
    cards.set(view.card, next);
    // Unlock siblings (recall/listen) once the word has been seen.
    for (const c of cards.values()) {
      if (c.note === prev.note && c.locked) {
        const { locked: _l, ...rest } = c;
        cards.set(c.id, { ...rest, due: addDays(dayStart(t), 1) });
      }
    }
    set({ events, cards });
  } else {
    // A word without cards (an HSK word sent to reviews, D8): its first review brings it into the engine.
    set({ events });
    const nid = noteOfCard(view.card);
    if (state.wordMap.has(nid)) rebuildNote([nid]);
  }
  broadcast('review');
  notifyLocalChange();
  return ev;
}

/** Undo a review recorded on this device. */
export async function undoReview(eventId: string): Promise<void> {
  const me = state.device;
  const done = await db.transaction('rw', db.events, db.kv, async () => {
    const ev = await db.events.get(eventId);
    if (!ev || ev.dev !== me) return false;
    await db.events.delete(eventId);
    await markDirty(monthOf(ev));
    return true;
  });
  if (!done) return;
  gen++;
  raw = raw.filter((e) => e.id !== eventId);
  rebuildAll();
  broadcast('undo');
  notifyLocalChange();
}

/** Rebuild the events and marks views and every card from what is in memory (after merges made with `rebuild: false`). */
export function rebuildAll(): void {
  const events = eventsView(raw, ctx);
  const marks = marksView(rawMarks, ctx);
  set({ events, marks, cards: cardsOf(ctx, events, marks, state.meta, state.settings) });
}

// ---------- status marks set by Hugo ----------

/**
 * New marks view, and the cards of one note derived again (a mark changes only its own word). The card memo is left
 * alone (memo D3): the word no longer matches its fingerprint and is replayed by the next full derivation.
 */
function rebuildNote(noteIds: string[]): void {
  const marks = marksView(rawMarks, ctx);
  const cards = new Map(state.cards);
  const es = engineSettings(state.settings);
  for (const id of new Set(noteIds)) {
    const note = state.wordMap.get(id);
    if (!note) continue;
    const evs = state.events.filter((e) => noteOfCard(e.card) === id);
    const ms = marks.filter((m) => m.note === id);
    // Only words in the engine's scope have cards (D8): a word whose last review or engine mark went away loses them.
    if (!ctx.wbIds.has(id) && !evs.length && !studiedIds([], ms).size) {
      for (const type of cardTypes(note, es)) cards.delete(cardIdOf(id, type));
      continue;
    }
    for (const c of deriveCards([note], evs, state.meta?.seeds ?? {}, es, ms)) cards.set(c.id, c);
  }
  set({ marks, cards });
}

/** Note ids a raw mark applies to in the current view (it may point at a renamed or linked word). */
function viewNote(m: StatusMark): string {
  if (!Object.keys(ctx.aliases).length) return m.note;
  return resolveMarkNotes([m], ctx.aliases, ctx.ids)[0]?.note ?? m.note;
}

/** Hugo sets the status of a word (every card of it): saved as a mark on this device, replayed with the reviews. */
export async function setNoteStatus(noteId: string, a: MarkKind, t = Date.now()): Promise<StatusMark> {
  const mark: StatusMark = { id: uid(), note: noteId, a, t, dev: state.device, mo: monthKey(t) };
  // The mark and its dirty month are saved together: a mark is never stored without being queued for upload.
  await db.transaction('rw', db.kv, async () => {
    const row = await markRow(mark.dev, mark.mo!);
    await kvSet(markKey(mark.dev, mark.mo!), [...row, mark]);
    await markMarksDirty(mark.mo!);
  });
  gen++;
  rawMarks = [...rawMarks, mark];
  rebuildNote([viewNote(mark)]);
  broadcast('mark');
  notifyLocalChange();
  return mark;
}

/**
 * Set or clear the Wrong label (wrong.ts, plan mobile-ux D6) on words: one `flag:wrong` / `unflag:wrong` mark per note
 * whose current state differs, judged on the alias-resolved marks shown (state.marks), so a renamed word is not marked
 * twice. Unknown note ids are skipped. A mark's time is at least 1 ms after the note's latest Wrong mark, so it wins
 * even when another device's clock ran ahead. All marks and their dirty months are saved in one transaction.
 * Returns the number of marks written. Wrong marks change no card, so only the marks view is rebuilt.
 */
export async function setWrong(noteIds: string[], on: boolean, t = Date.now()): Promise<number> {
  const latest = latestWrongMarks(state.marks);
  const a: MarkKind = on ? WRONG_ON : WRONG_OFF;
  const marks: StatusMark[] = [];
  for (const id of new Set(noteIds)) {
    if (!state.wordMap.has(id)) continue;
    const cur = latest.get(id);
    if ((cur?.a === WRONG_ON) === on) continue;
    const mt = cur && cur.t >= t ? cur.t + 1 : t;
    marks.push({ id: uid(), note: id, a, t: mt, dev: state.device, mo: monthKey(mt) });
  }
  if (!marks.length) return 0;
  const byMonth = new Map<string, StatusMark[]>();
  for (const m of marks) byMonth.set(m.mo!, [...(byMonth.get(m.mo!) ?? []), m]);
  await db.transaction('rw', db.kv, async () => {
    for (const [mo, list] of byMonth) {
      const row = await markRow(state.device, mo);
      await kvSet(markKey(state.device, mo), [...row, ...list]);
      await markMarksDirty(mo);
    }
  });
  gen++;
  rawMarks = [...rawMarks, ...marks];
  set({ marks: marksView(rawMarks, ctx) });
  broadcast('mark');
  notifyLocalChange();
  return marks.length;
}

/** Undo a mark set on this device. Marks of other devices are never changed here. */
export async function undoMark(markId: string): Promise<void> {
  const me = state.device;
  const gone = await db.transaction('rw', db.kv, async () => {
    const rows = await db.kv.where('k').startsWith(`${MARKS_PREFIX}${me}:`).toArray();
    for (const row of rows) {
      const key = parseMarkKey(row.k);
      if (!key || key.device !== me || !Array.isArray(row.v)) continue;
      const list = row.v as StatusMark[];
      const found = list.find((m) => m.id === markId);
      if (!found) continue;
      await kvSet(row.k, list.filter((m) => m.id !== markId));
      await markMarksDirty(key.month);
      return { ...found, dev: me, mo: key.month };
    }
    return null;
  });
  if (!gone) return;
  gen++;
  rawMarks = rawMarks.filter((m) => m.id !== markId);
  rebuildNote([viewNote(gone)]);
  broadcast('undo');
  notifyLocalChange();
}

const sameMarks = (a: StatusMark[], b: StatusMark[]) => {
  if (a.length !== b.length) return false;
  const key = (m: StatusMark) => JSON.stringify([m.id, m.note, m.a, m.t]);
  const x = a.map(key).sort();
  const y = b.map(key).sort();
  return x.every((k, i) => k === y[i]);
};

/**
 * Merge one marks file of another device (sync): the file is authoritative for that device and month, so it replaces
 * that row. Pass `rebuild: false` when merging many files, then call `rebuildAll()` once. Returns whether anything changed.
 */
export async function mergeDeviceMarks(device: string, month: string, marks: StatusMark[], opts: { rebuild?: boolean } = {}): Promise<boolean> {
  if (device === state.device) return false; // this device's marks are written only here
  const incoming = marks.map((m) => ({ ...m, dev: device, mo: month }));
  const changed = await db.transaction('rw', db.kv, async () => {
    const current = await markRow(device, month);
    if (sameMarks(current, incoming)) return false;
    await kvSet(markKey(device, month), incoming);
    return true;
  });
  if (!changed) return false;
  gen++;
  rawMarks = [...rawMarks.filter((m) => !(m.dev === device && m.mo === month)), ...incoming];
  if (opts.rebuild !== false) rebuildAll();
  broadcast('merge');
  return true;
}

/** This device's marks of one month, from the database (also those set in another tab), oldest first. */
export async function ownMonthMarks(month: string): Promise<StatusMark[]> {
  const me = state.device;
  const marks = (await markRow(me, month)).map((m) => ({ ...m, dev: me, mo: month }));
  return marks.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1));
}

/**
 * Add reviews and marks from a backup file: only ids not stored yet are added, nothing is overwritten. Rows of this
 * device have their months queued for upload again; rows of other devices keep their month, and their sync files stay
 * authoritative when they come in. Returns how many were added.
 */
export async function addRestored(events: ReviewEvent[], marks: StatusMark[]): Promise<{ events: number; marks: number }> {
  const me = state.device;
  const res = await db.transaction('rw', db.events, db.kv, async () => {
    const have = await db.events.bulkGet(events.map((e) => e.id));
    const seen = new Set<string>();
    const newEvents: ReviewEvent[] = [];
    events.forEach((e, i) => {
      if (have[i] || seen.has(e.id)) return;
      seen.add(e.id);
      newEvents.push({ ...e, mo: e.mo ?? monthKey(e.t) });
    });
    if (newEvents.length) await db.events.bulkAdd(newEvents);
    for (const mo of new Set(newEvents.filter((e) => e.dev === me).map((e) => e.mo!))) await markDirty(mo);

    const markIds = new Set((await loadMarks()).map((m) => m.id));
    const groups = new Map<string, StatusMark[]>();
    for (const m of marks) {
      if (markIds.has(m.id)) continue;
      markIds.add(m.id);
      const mo = m.mo ?? monthKey(m.t);
      const k = markKey(m.dev, mo);
      let g = groups.get(k);
      if (!g) groups.set(k, (g = []));
      g.push({ ...m, mo });
    }
    const newMarks: StatusMark[] = [];
    for (const [k, g] of groups) {
      const cur = await kvGet<unknown>(k, []);
      await kvSet(k, [...(Array.isArray(cur) ? (cur as StatusMark[]) : []), ...g]);
      newMarks.push(...g);
    }
    for (const mo of new Set(newMarks.filter((m) => m.dev === me).map((m) => m.mo!))) await markMarksDirty(mo);
    return { newEvents, newMarks };
  });
  const { newEvents, newMarks } = res;
  if (newEvents.length || newMarks.length) {
    gen++;
    raw = [...raw, ...newEvents];
    rawMarks = [...rawMarks, ...newMarks];
    rebuildAll();
    broadcast('merge');
    if ([...newEvents, ...newMarks].some((x) => x.dev === me)) notifyLocalChange();
  }
  return { events: newEvents.length, marks: newMarks.length };
}

// Events of month M have their time within M in the time zone of the device that wrote them (UTC−12 to UTC+14):
// a window of M ± 3 days holds them all, and lets the `t` index do the work instead of scanning every event.
function monthWindow(month: string): [number, number] {
  const [y, m] = month.split('-').map(Number);
  const pad = 3 * 86400000;
  return [Date.UTC(y, m - 1, 1) - pad, Date.UTC(y, m, 1) + pad];
}

async function storedMonth(device: string, month: string): Promise<ReviewEvent[]> {
  const [lo, hi] = monthWindow(month);
  // One bulk read, filtered here: much faster than a filtered cursor.
  const near = await db.events.where('t').between(lo, hi, true, true).toArray();
  return near.filter((e) => e.dev === device && monthOf(e) === month);
}

/**
 * Merge one review log file of another device (sync): the file is authoritative for that device and month.
 * Events in the database for that device and month that are not in the file are deleted; the file's events are stored,
 * stamped with the file's month. Pass `rebuild: false` when merging many files, then call `rebuildAll()` once.
 * Returns whether any event changed.
 */
export async function mergeDeviceEvents(device: string, month: string, events: ReviewEvent[], opts: { rebuild?: boolean } = {}): Promise<boolean> {
  if (device === state.device) return false; // this device's log is written only here
  const incoming = events.map((e) => ({ ...e, dev: device, mo: month }));
  const ids = new Set(incoming.map((e) => e.id));
  const { changed, removed } = await db.transaction('rw', db.events, async () => {
    const current = await storedMonth(device, month);
    const byId = new Map(current.map((e) => [e.id, e]));
    const removed = current.filter((e) => !ids.has(e.id)).map((e) => e.id);
    let changed = removed.length > 0;
    let write = changed;
    for (const e of incoming) {
      const c = byId.get(e.id);
      if (!c || c.card !== e.card || c.r !== e.r || c.t !== e.t || c.d !== e.d || c.m !== e.m) {
        changed = write = true;
        break;
      }
      if (c.mo !== month) write = true; // same event, not stamped yet
    }
    if (write) {
      if (removed.length) await db.events.bulkDelete(removed);
      await db.events.bulkPut(incoming);
    }
    return { changed, removed };
  });
  if (!changed) return false;
  gen++;
  const gone = new Set(removed);
  raw = [...raw.filter((e) => !gone.has(e.id) && !ids.has(e.id)), ...incoming];
  if (opts.rebuild !== false) rebuildAll();
  broadcast('merge');
  return true;
}

/** This device's events of one month, from the database (also those recorded in another tab), oldest first. */
export async function ownMonthEvents(month: string): Promise<ReviewEvent[]> {
  const events = await storedMonth(state.device, month);
  return events.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1));
}

/** Whether this device recorded anything under its id: reviews or status marks. */
export async function hasOwnEvents(): Promise<boolean> {
  if ((await db.events.where('dev').equals(state.device).count()) > 0) return true;
  const rows = await db.kv.where('k').startsWith(`${MARKS_PREFIX}${state.device}:`).toArray();
  return rows.some((r) => Array.isArray(r.v) && r.v.length > 0);
}

/** Give this device a new id (the id is already used by another device in the repository). Only before any review or mark. */
export async function renewDeviceId(): Promise<string> {
  if (await hasOwnEvents()) throw new Error('This device already has reviews under its id.');
  const id = newDeviceId();
  await db.transaction('rw', db.kv, async () => {
    await kvSet('deviceId', id);
    await kvSet('dirty', {});
    await kvSet('marksDirty', {});
    await kvSet('acctDirty', {});
    await kvSet('acctMarksDirty', {});
    await db.kv.delete('acctSig');
  });
  gen++;
  set({ device: id });
  broadcast('device');
  return id;
}

/** Meaning in the chosen language, with where it came from. */
export function meaning(note: Note, lang: Lang): { text: string; source: 'excel' | 'auto' | 'en' | 'fr' } {
  if (lang === 'fr') {
    if (note.fr) return { text: note.fr, source: 'excel' };
    if (note.frAuto) return { text: note.frAuto, source: 'auto' };
    return { text: note.en, source: 'en' };
  }
  if (note.en) return { text: note.en, source: 'excel' };
  if (note.fr) return { text: note.fr, source: 'fr' };
  return { text: note.frAuto ?? '', source: 'auto' };
}

export async function wipeAll(): Promise<void> {
  clearTimeout(memoTimer);
  memoPending = false;
  await db.delete();
  try {
    // Every hz.* key, the workbook switch `hz.wb` included (features.ts).
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i) ?? '');
    for (const k of keys) if (k.startsWith('hz.')) localStorage.removeItem(k);
  } catch {
    // ignore
  }
  location.reload();
}
