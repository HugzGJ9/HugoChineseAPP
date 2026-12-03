// The store with HSK lists (plan 2026-12-02-hsk30-lists D5–D9, WP2 step 5): public mode, links, statuses, engine scope.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import type { Note, StatusMark, VocabFile } from './types';
import { deriveCards } from './engine/schedule';
import { buildQueue } from './engine/queue';
import { hskFixture } from './hsk/fixture';
import { studyNotes } from './hsk/book';
import type { HskData } from './hsk/load';

class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}

let ls: MemStorage;
beforeEach(() => {
  ls = new MemStorage();
  vi.stubGlobal('localStorage', ls);
});
afterEach(() => vi.unstubAllGlobals());

/** A fresh copy of the app's modules on `idb`, with these HSK lists (null = they fail to load). */
async function device(idb = new IDBFactory(), data: HskData | null = hskFixture()) {
  vi.resetModules();
  Dexie.dependencies.indexedDB = idb;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  const load = await import('./hsk/load');
  load.setHskDataForTests(data);
  const store = await import('./store');
  const db = await import('./db');
  const book = await import('./hsk/book');
  await store.init();
  await store.whenHskLoaded();
  return { store, db, book, load, idb };
}

const T0 = new Date(2026, 10, 2, 10).getTime();
const DAY = 86400000;

function note(hanzi: string, num: string, row: number, over: Partial<Note> = {}): Note {
  return {
    id: `v:${hanzi}|${num.replace(/[0-9\s]/g, '')}`,
    kind: 'vocab',
    hanzi,
    alts: [],
    pinyin: num,
    pinyinNum: num,
    en: 'mine',
    notes: [],
    tags: [],
    refs: [{ sheet: 'Vocab', row }],
    order: row,
    studied: false,
    examples: [],
    ...over,
  };
}

function vocab(notes: Note[]): VocabFile {
  return {
    version: 1,
    importedAt: T0,
    source: { name: 'Hugo_chinese_vocab.xlsx', modified: T0, size: 1000 },
    hash: `h${notes.map((n) => n.id).join()}`,
    notes,
    issues: [],
    seeds: {},
    report: [{ name: 'Vocab', kind: 'vocab', rows: notes.length, notes: notes.length, studied: 0, colours: {} }],
  };
}

const kvKeys = async (db: typeof import('./db')) => (await db.db.kv.toCollection().primaryKeys()).map(String).sort();

describe('public mode (switch off)', () => {
  it('shows the HSK words and leaves the notes table untouched', async () => {
    const { store, db } = await device();
    const s = store.getState();
    expect(s.wb).toBe(false);
    expect(s.hskState).toBe('ok');
    expect(s.hskPending).toEqual([]);
    expect(s.words).toHaveLength(12);
    expect(s.wordMap.get('v:爱|ai')?.hanzi).toBe('爱');
    expect(s.hsk?.notes).toHaveLength(12);
    expect(s.notes).toEqual([]);
    expect(s.meta).toBeNull();
    expect(await db.db.notes.count()).toBe(0);
    expect(await db.kvGet('vocabMeta', null)).toBeNull();
    // Untouched words have no cards (D8).
    expect(s.cards.size).toBe(0);
    expect(ls.getItem('hz.wb')).toBeNull();
    expect((await kvKeys(db)).some((k) => /hsk/i.test(k))).toBe(false);
  });

  it('an HSK status survives a reload, stored as an ordinary mark', async () => {
    const a = await device();
    await a.store.setNoteStatus('v:爱|ai', 'st:mastered', T0);
    const { wordStatuses } = a.book;
    const st = (s: ReturnType<typeof a.store.getState>) => wordStatuses(s.notes, s.marks, s.meta?.colourSince, s.words).get('v:爱|ai');
    expect(st(a.store.getState())).toBe('mastered');
    const b = await device(a.idb);
    expect(st(b.store.getState())).toBe('mastered');
    expect((await kvKeys(b.db)).filter((k) => k.startsWith('marks:'))).toHaveLength(1);
    expect((await kvKeys(b.db)).some((k) => /hsk/i.test(k))).toBe(false);
    // A status mark does not bring the word into reviews.
    expect(b.store.getState().cards.size).toBe(0);
  });

  it('setWrong works on an HSK id and skips unknown ids', async () => {
    const { store } = await device();
    expect(await store.setWrong(['v:只|zhi~1', 'v:不在|buzai'], true, T0)).toBe(1);
    expect(store.getState().marks).toEqual([expect.objectContaining({ note: 'v:只|zhi~1', a: 'flag:wrong' })]);
  });

  it('a first review brings a word into the engine; it is due the next day; undo takes it out again', async () => {
    const { store } = await device();
    const fresh = store.cardFor('v:爱|ai#recog');
    expect(fresh).toMatchObject({ id: 'v:爱|ai#recog', note: 'v:爱|ai', state: 0, reps: 0 });
    expect(store.getState().cards.has('v:爱|ai#recog')).toBe(false);
    expect(store.cardFor('v:不在|buzai#recog')).toBeUndefined();

    const ev = await store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    const s = store.getState();
    expect(s.cards.get('v:爱|ai#recog')).toMatchObject({ reps: 1, nEvents: 1 });
    expect([...s.cards.values()].every((c) => c.note === 'v:爱|ai')).toBe(true);
    const q = buildQueue([...s.cards.values()], s.wordMap, s.events, s.settings, T0 + DAY);
    expect(q.cards).toContain('v:爱|ai#recog');

    await store.undoReview(ev.id);
    expect(store.getState().cards.size).toBe(0);
  });

  it('an engine mark brings a word in, its status mark alone does not', async () => {
    const { store } = await device();
    await store.setNoteStatus('v:谁|shei', 'st:studying', T0);
    expect(store.getState().cards.size).toBe(0);
    await store.setNoteStatus('v:谁|shei', 'suspend', T0 + 1);
    expect(store.getState().cards.get('v:谁|shei#recog')?.suspended).toBe(true);
  });

  it('lists that fail to load: an error state, a Retry that loads them', async () => {
    const { store, load } = await device(new IDBFactory(), null);
    expect(store.getState()).toMatchObject({ hskState: 'error', hsk: null, words: [] });
    expect(store.getState().hskError).toMatch(/unavailable/);
    load.setHskDataForTests(hskFixture());
    await store.reloadHsk();
    expect(store.getState()).toMatchObject({ hskState: 'ok', hskPending: [] });
    expect(store.getState().words).toHaveLength(12);
  });
});

describe('workbook mode (switch on)', () => {
  const mine = () => [note('学习', 'xue2 xi2', 2), note('只', 'zhi3', 3), note('词', 'ci2', 4)];

  it('a word list turns an unset switch on and links it', async () => {
    const { store } = await device();
    await store.setVocab(vocab(mine()));
    const s = store.getState();
    expect(s.wb).toBe(true);
    expect(ls.getItem('hz.wb')).toBe('true');
    expect(s.hsk!.link.get('v:学习|xuexi')).toBe('v:学习|xuexi');
    expect(s.hsk!.link.get('v:只|zhi~3')).toBe('v:只|zhi');
    // 3 workbook notes, then the 10 HSK words not linked.
    expect(s.words.map((n) => n.id).slice(0, 3)).toEqual(mine().map((n) => n.id));
    expect(s.words).toHaveLength(13);
    expect(s.wordMap.get('v:学习|xuexi')!.en).toBe('mine');
    expect(s.hsk!.byNote.get('v:只|zhi')).toEqual([expect.objectContaining({ level: '3', k: 1 })]);
  });

  it('a switch turned off stays off when a list comes in', async () => {
    ls.setItem('hz.wb', 'false');
    const { store } = await device();
    await store.setVocab(vocab(mine()));
    expect(store.getState().wb).toBe(false);
    expect(store.getState().words).toHaveLength(12);
    expect(store.getState().cards.size).toBe(0);
  });

  it('workbook cards are exactly what deriveCards gives his notes', async () => {
    const { store } = await device();
    await store.setVocab(vocab(mine()));
    await store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0);
    await store.setNoteStatus('v:词|ci', 'known', T0 + 1000);
    await store.updateSettings({ retention: 0.85 });
    const s = store.getState();
    const want = deriveCards(s.notes, s.events, s.meta!.seeds, { retention: s.settings.retention, spreadDays: s.settings.spreadDays, recall: s.settings.recall, listen: s.settings.listen }, s.marks);
    expect(new Map(want.map((c) => [c.id, c]))).toEqual(s.cards);
  });

  it('a mark set on a suffixed id in public mode follows his word once linked, and stays stored as it was', async () => {
    const a = await device();
    const m: StatusMark = await a.store.setNoteStatus('v:只|zhi~3', 'st:notknown', T0);
    await a.store.setVocab(vocab(mine()));
    const s = a.store.getState();
    expect(s.marks.find((x) => x.id === m.id)!.note).toBe('v:只|zhi');
    expect(a.book.wordStatuses(s.notes, s.marks, s.meta?.colourSince, s.words).get('v:只|zhi')).toBe('notknown');
    const stored = await a.db.kvGet<StatusMark[]>(`marks:${s.device}:${m.mo}`, []);
    expect(stored.map((x) => x.note)).toEqual(['v:只|zhi~3']);
    // After a restart (the switch is now on).
    const b = await device(a.idb);
    expect(b.store.getState().wb).toBe(true);
    expect(b.store.getState().marks[0].note).toBe('v:只|zhi');
  });

  it('setVocab re-links: a word gone from his list is an HSK word again', async () => {
    const { store } = await device();
    await store.setVocab(vocab(mine()));
    expect(store.getState().wordMap.has('v:只|zhi~3')).toBe(false);
    await store.setVocab(vocab([note('学习', 'xue2 xi2', 2)]));
    const s = store.getState();
    expect(s.hsk!.link.has('v:只|zhi~3')).toBe(false);
    expect(s.wordMap.get('v:只|zhi~3')!.hanzi).toBe('只');
    expect(s.words).toHaveLength(12);
  });

  it('a review of a linked word goes to his note', async () => {
    const { store } = await device();
    await store.setVocab(vocab(mine()));
    await store.recordReview('v:只|zhi~3#recog', 3, 'reveal', 1000, T0);
    const s = store.getState();
    expect(s.events[0].card).toBe('v:只|zhi#recog');
    expect(s.cards.get('v:只|zhi#recog')).toMatchObject({ reps: 1 });
    expect(s.cards.has('v:只|zhi~3#recog')).toBe(false);
  });
});

describe('HSK 7–9 merged after ready', () => {
  const mine = () => [note('学习', 'xue2 xi2', 2), note('只', 'zhi3', 3), note('词', 'ci2', 4)];

  /** Like device(), but returns as soon as init does (HSK 7–9 still merging). */
  async function start(idb: IDBFactory) {
    vi.resetModules();
    Dexie.dependencies.indexedDB = idb;
    Dexie.dependencies.IDBKeyRange = IDBKeyRange;
    const load = await import('./hsk/load');
    load.setHskDataForTests(hskFixture());
    const store = await import('./store');
    await store.init();
    return { store };
  }

  type S = ReturnType<Awaited<ReturnType<typeof start>>['store']['getState']>;
  /** The cards a full derivation gives: workbook notes plus words with a review or engine mark, in word order. */
  const full = (s: S) => {
    const scope = studyNotes(s.words, new Set(s.wb ? s.notes.map((n) => n.id) : []), s.events, s.marks);
    const es = { retention: s.settings.retention, spreadDays: s.settings.spreadDays, recall: s.settings.recall, listen: s.settings.listen };
    return deriveCards(scope, s.events, s.meta?.seeds ?? {}, es, s.marks);
  };

  it('no HSK 7–9 word studied: the views and cards stay the same objects', async () => {
    const a = await device();
    await a.store.setVocab(vocab(mine()));
    await a.store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0);
    await a.store.setNoteStatus('v:谁|shei', 'st:studying', T0 + 1);
    const { store } = await start(a.idb);
    const s0 = store.getState();
    expect(s0.hskPending).toEqual(['7-9']);
    expect(s0.wordMap.has('v:爱戴|aidai')).toBe(false);
    await store.whenHskLoaded();
    const s1 = store.getState();
    expect(s1.hskPending).toEqual([]);
    expect(s1.wordMap.has('v:爱戴|aidai')).toBe(true);
    expect(s1.cards).toBe(s0.cards);
    expect(s1.events).toBe(s0.events);
    expect(s1.marks).toBe(s0.marks);
    expect([...s1.cards.values()]).toEqual(full(s1));
  });

  it('a reviewed HSK 7–9 word gets its cards at the merge, as a full derivation gives them', async () => {
    const a = await device();
    await a.store.setVocab(vocab(mine()));
    await a.store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0);
    await a.store.recordReview('v:爱戴|aidai#recog', 2, 'reveal', 1000, T0 + 1000);
    await a.store.setNoteStatus('v:熟悉|shuxi', 'known', T0 + 2000);
    const { store } = await start(a.idb);
    const s0 = store.getState();
    expect(s0.cards.has('v:爱戴|aidai#recog')).toBe(false);
    await store.whenHskLoaded();
    const s1 = store.getState();
    expect(s1.cards.get('v:爱戴|aidai#recog')).toMatchObject({ reps: 1, nEvents: 1 });
    // Same cards, same order as a full derivation; the cards that were there are the same objects.
    expect([...s1.cards.values()]).toEqual(full(s1));
    for (const [id, c] of s0.cards) expect(s1.cards.get(id)).toBe(c);
    // Without a full derivation: the numbers of the last one (at start, 4 words) stand.
    expect(store.cardStats().total).toBe(4);
  });

  it('a review recorded while the lists merge: the cards are still a full derivation', async () => {
    const a = await device();
    await a.store.setVocab(vocab(mine()));
    await a.store.recordReview('v:爱戴|aidai#recog', 3, 'reveal', 1000, T0);
    const { store } = await start(a.idb);
    await store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0 + DAY);
    await store.whenHskLoaded();
    const s = store.getState();
    expect(s.hskPending).toEqual([]);
    expect(s.cards.get('v:学习|xuexi#recog')).toMatchObject({ reps: 1 });
    expect(s.cards.get('v:爱戴|aidai#recog')).toMatchObject({ reps: 1 });
    expect([...s.cards.values()]).toEqual(full(s));
  });
});
