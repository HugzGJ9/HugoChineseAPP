// Account sync (plan 2026-12-05-accounts WP2): devices with their own IndexedDB and storage, on the in-memory account
// backend of fake.ts. No test touches the network or supabase-js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { hskFixture } from '../hsk/fixture';
import type { HskData } from '../hsk/load';
import type { Note, VocabFile } from '../types';
import { FakeAccountServer, MemStorage } from './fake';
import type { EventsBody, MarksBody } from './types';

const ENV = { url: 'https://abcdefghijklmnopqrst.supabase.co', key: 'sb_publishable_test1234', apple: false };
const T0 = new Date(2026, 10, 2, 10).getTime();
const NOV = '2026-11';

let server: FakeAccountServer;

beforeEach(() => {
  server = new FakeAccountServer();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

interface Opts {
  idb?: IDBFactory;
  storage?: MemStorage;
  wb?: boolean;
  hsk?: HskData | null;
}

/** One device: fresh modules, its own database and storage (pass both of another device to restart it). */
async function device(opts: Opts = {}) {
  vi.resetModules();
  const idb = opts.idb ?? new IDBFactory();
  Dexie.dependencies.indexedDB = idb;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  const storage = opts.storage ?? new MemStorage();
  if (!opts.storage && opts.wb !== undefined) storage.setItem('hz.wb', JSON.stringify(opts.wb));
  vi.stubGlobal('localStorage', storage);
  (await import('../hsk/load')).setHskDataForTests(opts.hsk === undefined ? hskFixture() : opts.hsk);
  const store = await import('../store');
  const db = await import('../db');
  (await import('./config')).setAccountEnvForTests(ENV);
  const client = await import('./client');
  const conn = server.connect(storage);
  client.setConnectionForTests(conn, storage);
  const acct = await import('./index');
  const asy = await import('./sync');
  await store.init();
  await store.whenHskLoaded();
  await acct.startAccount(null);
  await acct.accountSyncNow();
  return { store, db, acct, asy, conn, storage, idb, id: () => store.getState().device };
}
type Device = Awaited<ReturnType<typeof device>>;

async function signIn(d: Device, email: string): Promise<void> {
  await d.acct.sendEmailCode(email);
  await d.acct.verifyEmailCode(email, server.lastCode(email));
  await d.acct.accountSyncNow();
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const rowOf = (email: string, kind: 'events' | 'marks', device: string, month = NOV) => server.rows(email).get(`${kind}/${device}/${month}`);
const eventCards = (email: string, device: string, month = NOV) => ((rowOf(email, 'events', device, month)?.body as EventsBody | undefined)?.events ?? []).map((r) => r[1]);
const markNotes = (email: string, device: string, month = NOV) => ((rowOf(email, 'marks', device, month)?.body as MarksBody | undefined)?.marks ?? []).map((r) => r[1]);
const pushes = () => server.calls.filter((c) => c.startsWith('push:'));

function snapshot(cards: Map<string, { due: number; stability: number; reps: number; state: number }>) {
  return [...cards.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, c]) => [id, c.due, c.stability.toFixed(6), c.reps, c.state]);
}

function note(i: number, over: Partial<Note> = {}): Note {
  return {
    id: `v:词${i}|ci${i}`,
    kind: 'vocab',
    hanzi: `词${i}`,
    alts: [],
    pinyin: 'cí',
    pinyinNum: 'ci2',
    en: `word ${i}`,
    notes: [],
    tags: [],
    refs: [{ sheet: 'HSK四级', row: i + 2 }],
    order: i,
    studied: false,
    examples: [],
    ...over,
  };
}

/** His workbook: 4 words, the first is 爱 with the HSK id (a linked row with the same id). */
function workbook(): VocabFile {
  const notes = [0, 1, 2, 3].map((i) => note(i));
  notes[0] = { ...notes[0], id: 'v:爱|ai', hanzi: '爱', pinyin: 'ài', pinyinNum: 'ai4' };
  return { version: 1, importedAt: T0, source: { name: 'Hugo_chinese_vocab.xlsx', modified: T0, size: 1000 }, hash: 'h', notes, issues: [], seeds: {}, report: [] };
}

describe('upload filter: only public HSK progress leaves the device (D3)', () => {
  it('a workbook device pushes HSK ids only, and settings without fileName or qm.*', async () => {
    const pc = await device({ wb: true });
    await pc.store.setVocab(workbook());
    await pc.store.setNoteStatus('v:爱|ai', 'st:studying', T0);
    await pc.store.setNoteStatus('v:学习|xuexi', 'st:mastered', T0 + 1);
    await pc.store.setNoteStatus('v:词1|ci1', 'st:mastered', T0 + 2);
    await pc.store.setNoteStatus('g:把|ba', 'st:studying', T0 + 3);
    await pc.store.setNoteStatus('m:个|ge', 'st:studying', T0 + 4);
    await pc.store.setNoteStatus('s:看|kan', 'st:studying', T0 + 5);
    await pc.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0 + 10);
    await pc.store.recordReview('v:词2|ci2#recog', 3, 'reveal', 1000, T0 + 11);
    await pc.store.recordReview('v:旧|jiu#recog', 3, 'reveal', 1000, T0 + 12);
    await pc.store.updateSettings({ newVocab: 7, fileName: 'Hugo_chinese_vocab.xlsx', prefs: { lang: 'fr', 'qm.tag': 'HSK四级' } });

    await signIn(pc, 'hugo@example.com');
    expect(pc.store.getState().account).toMatchObject({ state: 'in', email: 'hugo@example.com', provider: 'email', role: 'standard', sync: 'idle' });
    expect(eventCards('hugo@example.com', pc.id())).toEqual(['v:爱|ai#recog']);
    expect(markNotes('hugo@example.com', pc.id()).sort()).toEqual(['v:学习|xuexi', 'v:爱|ai']);
    const all = JSON.stringify([...server.rows('hugo@example.com').values()]);
    expect(all).not.toMatch(/词|g:|m:|s:|旧/);
    const settings = server.user('hugo@example.com')!.settings!.body;
    expect(settings).toMatchObject({ v: 1, newVocab: 7, prefs: { lang: 'fr' } });
    expect(JSON.stringify(settings)).not.toMatch(/fileName|qm\.|xlsx/);
    // Queues are empty once sent; an unchanged month is not sent again.
    expect(await pc.store.dirtyAcctMonths('events')).toEqual({});
    const n = pushes().length;
    await pc.asy.queueRecheck(T0);
    await pc.acct.accountSyncNow();
    expect(pushes()).toHaveLength(n);
  });
});

describe('two devices, one account', () => {
  it('two guest devices converge; an undo and a Wrong label follow', async () => {
    const a = await device();
    await a.store.setNoteStatus('v:爱|ai', 'st:studying', T0);
    const ev = await a.store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0 + 1000);
    await signIn(a, 'hugo@example.com');

    const b = await device();
    await b.store.recordReview('v:熟悉|shuxi#recog', 2, 'reveal', 1000, T0 + 2000);
    await b.store.setNoteStatus('v:成功|chenggong', 'st:mastered', T0 + 2500);
    await signIn(b, 'hugo@example.com');
    await a.acct.accountSyncNow();

    const ids = (d: Device) => ({
      events: d.store.getState().events.map((e) => e.id).sort(),
      marks: d.store.getState().marks.map((m) => m.id).sort(),
    });
    expect(ids(a)).toEqual(ids(b));
    expect(ids(a).events).toHaveLength(2);
    expect(ids(a).marks).toHaveLength(2);
    expect(snapshot(a.store.getState().cards)).toEqual(snapshot(b.store.getState().cards));
    expect(b.store.getState().cards.get('v:学习|xuexi#recog')?.reps).toBe(1);

    // Undo on A: the event leaves B too.
    await a.store.undoReview(ev.id);
    await a.acct.accountSyncNow();
    await b.acct.accountSyncNow();
    expect(b.store.getState().events.map((e) => e.id)).not.toContain(ev.id);
    expect(snapshot(a.store.getState().cards)).toEqual(snapshot(b.store.getState().cards));

    // A Wrong label set on A shows on B.
    await a.store.setWrong(['v:爱|ai'], true, T0 + 5000);
    await a.acct.accountSyncNow();
    await b.acct.accountSyncNow();
    const { wrongNotes } = await import('../wrong');
    expect(wrongNotes(b.store.getState().marks).has('v:爱|ai')).toBe(true);
  });

  it('settings follow to a device without a sync target, newest wins', async () => {
    const a = await device();
    await signIn(a, 'hugo@example.com');
    await a.store.updateSettings({ newVocab: 3, prefs: { lang: 'fr' } });
    await a.acct.accountSyncNow();
    const b = await device();
    await signIn(b, 'hugo@example.com');
    expect(b.store.getState().settings.newVocab).toBe(3);
    expect(b.store.getState().settings.prefs).toMatchObject({ lang: 'fr' });
  });
});

describe('pull robustness', () => {
  it('a bad row is skipped (rev not recorded), marks of a newer format ask for an update, the rest is merged', async () => {
    const F = ['id', 'card', 'r', 't', 'd', 'm'];
    server.seed('hugo@example.com', 'events', 'iphone-1', NOV, { device: 'iphone-1', month: NOV, fields: F, events: [['e1', 'v:爱|ai#recog', 3, T0, 0, 'reveal']] });
    const bad = server.seed('hugo@example.com', 'events', 'iphone-2', NOV, { device: 'iphone-2', month: NOV, fields: F, events: [['e2', 'v:爱|ai#recog', 9, T0, 0, '']] });
    const newer = server.seed('hugo@example.com', 'marks', 'iphone-1', NOV, { device: 'iphone-1', month: NOV, v: 2, fields: ['id', 'note', 'a', 't'], marks: [] });
    const d = await device();
    await signIn(d, 'hugo@example.com');
    expect(d.store.getState().events.map((e) => e.id)).toEqual(['e1']);
    expect(d.store.getState().account).toMatchObject({ state: 'in', sync: 'idle', updateNeeded: true });
    const known = await d.db.kvGet<Record<string, number>>('acctKnown', {});
    expect(known[`events/iphone-1/${NOV}`]).toBeGreaterThan(0);
    expect(Object.values(known)).not.toContain(bad);
    expect(Object.values(known)).not.toContain(newer);
  });
});

describe('one channel per device-month (D4)', () => {
  it('a device the file sync has seen is never merged from the account, also after syncShas was emptied', async () => {
    const x = await device();
    await x.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(x, 'hugo@example.com');
    expect(eventCards('hugo@example.com', x.id())).toEqual(['v:爱|ai#recog']);

    const pc = await device({ wb: true });
    await pc.db.kvSet('syncShas', { [`events/${x.id()}/${NOV}.json`]: 'sha1' });
    await signIn(pc, 'hugo@example.com');
    expect(pc.store.getState().events).toHaveLength(0);
    expect(await pc.db.kvGet('acctFileDevices', [])).toContain(x.id());

    // unlinkRepo empties syncShas: the set does not shrink.
    await pc.db.kvSet('syncShas', {});
    await x.store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0 + 1);
    await x.acct.accountSyncNow();
    await pc.acct.accountSyncNow();
    expect(pc.store.getState().events).toHaveLength(0);
    expect(await pc.db.kvGet('acctFileDevices', [])).toContain(x.id());
  });

  it('no settings pull where a sync target exists', async () => {
    const x = await device();
    await signIn(x, 'hugo@example.com');
    await x.store.updateSettings({ newVocab: 3 });
    await x.acct.accountSyncNow();

    const pc = await device({ wb: true });
    await pc.db.kvSet('syncTarget', 'onedrive');
    const before = server.calls.length;
    await signIn(pc, 'hugo@example.com');
    expect(pc.store.getState().settings.newVocab).toBe(10);
    expect(server.calls.slice(before)).not.toContain('readSettings');
    // Its own settings still go to the account when newer (the account keeps its newer ones here).
    expect(server.user('hugo@example.com')!.settings!.body.newVocab).toBe(3);
  });
});

describe('owner and device claim', () => {
  it('another account on a device holding the owner’s progress: refused, nothing pushed or pulled', async () => {
    const pc = await device({ wb: true });
    await pc.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(pc, 'a@example.com');
    expect(await pc.acct.signOut()).toBe('done');
    expect(pc.store.getState().account.state).toBe('guest');
    expect(await pc.db.kvGet('acctOwner', null)).toBe(server.user('a@example.com')!.id);

    // B has progress of its own in its account: it must not come here.
    server.seed('b@example.com', 'events', 'iphone-b', NOV, JSON.parse(JSON.stringify({ device: 'iphone-b', month: NOV, fields: ['id', 'card', 'r', 't', 'd', 'm'], events: [['eb', 'v:学习|xuexi#recog', 3, T0, 0, '']] })));
    const before = server.calls.length;
    await pc.acct.sendEmailCode('b@example.com');
    await expect(pc.acct.verifyEmailCode('b@example.com', server.lastCode('b@example.com'))).rejects.toMatchObject({ kind: 'owner' });
    await pc.acct.accountSyncNow();
    expect(server.calls.slice(before)).toEqual([]);
    expect(server.rows('b@example.com').size).toBe(1);
    expect(pc.store.getState().events.map((e) => e.card)).toEqual(['v:爱|ai#recog']);
    expect(pc.store.getState().account).toMatchObject({ state: 'guest', sync: 'blocked' });
    expect(pc.storage.getItem('hz.acct.auth')).toBeNull();

    // The same owner again: what was queued meanwhile is sent.
    await pc.store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0 + 1);
    await signIn(pc, 'a@example.com');
    expect(eventCards('a@example.com', pc.id()).sort()).toEqual(['v:学习|xuexi#recog', 'v:爱|ai#recog']);
  });

  it('a taken device id is renewed when the device has nothing under it', async () => {
    const a = await device();
    await a.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(a, 'hugo@example.com');

    const first = await device();
    await first.db.kvSet('deviceId', a.id());
    const b = await device({ idb: first.idb, storage: first.storage });
    expect(b.id()).toBe(a.id());
    await signIn(b, 'hugo@example.com');
    expect(b.id()).not.toBe(a.id());
    expect(b.store.getState().account).toMatchObject({ state: 'in', sync: 'idle' });
    // It pulled A's reviews.
    expect(b.store.getState().events.map((e) => e.card)).toEqual(['v:爱|ai#recog']);
  });

  it('a taken device id with reviews under it: blocked, nothing written', async () => {
    const a = await device();
    await a.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(a, 'hugo@example.com');
    const rev = rowOf('hugo@example.com', 'events', a.id())!.rev;

    const first = await device();
    await first.db.kvSet('deviceId', a.id());
    const b = await device({ idb: first.idb, storage: first.storage });
    await b.store.recordReview('v:学习|xuexi#recog', 3, 'reveal', 1000, T0 + 5);
    const n = pushes().length;
    await signIn(b, 'hugo@example.com');
    expect(b.store.getState().account).toMatchObject({ state: 'in', sync: 'blocked', message: expect.stringMatching(/already uses the id/) });
    expect(pushes()).toHaveLength(n);
    expect(rowOf('hugo@example.com', 'events', a.id())!.rev).toBe(rev);
    expect(b.id()).toBe(a.id());
  });
});

describe('fill (D6)', () => {
  it('offers the other devices’ months the account lacks, never over an existing row', async () => {
    const pc = await device({ wb: true });
    const ev = (id: string, card: string, t: number) => ({ id, card, r: 3 as const, t, d: 0, m: 'reveal', dev: 'iphone-1' });
    // From the file sync: the iPhone's October and November (HSK and workbook words).
    await pc.store.mergeDeviceEvents('iphone-1', '2026-10', [ev('i1', 'v:爱|ai#recog', T0 - 20 * 86400000)]);
    await pc.store.mergeDeviceEvents('iphone-1', NOV, [ev('i2', 'v:学习|xuexi#recog', T0), ev('i3', 'v:词1|ci1#recog', T0 + 1)]);
    await pc.store.mergeDeviceMarks('iphone-1', NOV, [{ id: 'im1', note: 'v:爱|ai', a: 'st:mastered', t: T0, dev: 'iphone-1' }]);
    await pc.db.kvSet('syncShas', { 'events/iphone-1/2026-10.json': 's1', [`events/iphone-1/${NOV}.json`]: 's2' });
    // The iPhone already pushed its October itself (a different version).
    const body = { device: 'iphone-1', month: '2026-10', fields: ['id', 'card', 'r', 't', 'd', 'm'], events: [['i1', 'v:爱|ai#recog', 4, T0 - 20 * 86400000, 0, 'reveal']] };
    const rev = server.seed('hugo@example.com', 'events', 'iphone-1', '2026-10', body);

    await signIn(pc, 'hugo@example.com');
    expect(rowOf('hugo@example.com', 'events', 'iphone-1', '2026-10')!.rev).toBe(rev);
    expect(eventCards('hugo@example.com', 'iphone-1')).toEqual(['v:学习|xuexi#recog']);
    expect(markNotes('hugo@example.com', 'iphone-1')).toEqual(['v:爱|ai']);
    expect(await pc.db.kvGet('acctFill', true)).toBe(false);
    // Its own copy of the iPhone's October is untouched (the file sync's device, D4).
    expect(pc.store.getState().events.find((e) => e.id === 'i1')?.r).toBe(3);

    // Once only.
    const n = pushes().length;
    await pc.store.mergeDeviceEvents('iphone-1', '2026-09', [ev('i9', 'v:爱|ai#recog', T0 - 50 * 86400000)]);
    await pc.acct.accountSyncNow();
    expect(pushes()).toHaveLength(n);
  });
});

describe('HSK book and offline', () => {
  it('HSK 7–9 not loaded: nothing is pushed, the queue waits', async () => {
    const fx = hskFixture();
    const d = await device({ hsk: { ...fx, levels: fx.levels.filter((l) => l.level !== '7-9') } });
    expect(d.store.getState().hskState).toBe('error');
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(d, 'hugo@example.com');
    expect(pushes()).toEqual([]);
    expect(Object.keys(await d.store.dirtyAcctMonths('events'))).toContain(NOV);
  });

  it('offline: queues kept, back-off, sent later, nothing deleted', async () => {
    const d = await device();
    await signIn(d, 'hugo@example.com');
    server.offline = true;
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await d.acct.accountSyncNow();
    expect(d.store.getState().account).toMatchObject({ state: 'in', sync: 'error', message: expect.stringMatching(/kept on this device/) });
    expect(d.acct.nextAccountSync()).toBeGreaterThan(Date.now());
    expect(Object.keys(await d.store.dirtyAcctMonths('events'))).toEqual([NOV]);
    expect(rowOf('hugo@example.com', 'events', d.id())).toBeUndefined();

    server.offline = false;
    await d.acct.accountSyncNow();
    expect(d.store.getState().account.sync).toBe('idle');
    expect(eventCards('hugo@example.com', d.id())).toEqual(['v:爱|ai#recog']);
    expect(await d.store.dirtyAcctMonths('events')).toEqual({});
    expect(d.store.getState().events).toHaveLength(1);
  });
});

describe('sign-out and lost session (D8)', () => {
  it('unsaved unless forced; a public device then forgets everything', async () => {
    const reload = vi.fn();
    const d = await device();
    vi.stubGlobal('location', { reload });
    await signIn(d, 'hugo@example.com');
    server.offline = true;
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    expect(await d.acct.unsavedAccountChanges()).toBe(1);
    expect(await d.acct.signOut()).toBe('unsaved');
    expect(d.store.getState().events).toHaveLength(1);
    expect(d.storage.getItem('hz.acct.auth')).not.toBeNull();

    expect(await d.acct.signOut({ force: true })).toBe('done');
    expect(reload).toHaveBeenCalled();
    expect(d.storage.getItem('hz.acct.auth')).toBeNull();
    const names = (await d.idb.databases()).map((x) => x.name);
    expect(names).not.toContain('hugo-zhongwen');
  });

  it('a workbook device keeps its data and owner', async () => {
    const d = await device({ wb: true });
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(d, 'hugo@example.com');
    expect(await d.acct.signOut()).toBe('done');
    expect(d.store.getState().account.state).toBe('guest');
    expect(d.store.getState().events).toHaveLength(1);
    expect(await d.db.kvGet('acctOwner', null)).toBe(server.user('hugo@example.com')!.id);
    expect(await d.db.kvGet('acct', null)).toBeNull();
  });

  it('a session that ends by itself: out, data kept, queues keep filling, a new sign-in sends them', async () => {
    const d = await device();
    await signIn(d, 'hugo@example.com');
    d.conn.expire();
    await tick();
    await tick();
    expect(d.store.getState().account).toMatchObject({ state: 'out', email: 'hugo@example.com' });
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    expect(Object.keys(await d.store.dirtyAcctMonths('events'))).toEqual([NOV]);
    expect(d.store.getState().events).toHaveLength(1);

    // A restart keeps `out`.
    const again = await device({ idb: d.idb, storage: d.storage });
    expect(again.store.getState().account.state).toBe('out');
    await signIn(again, 'hugo@example.com');
    expect(eventCards('hugo@example.com', again.id())).toEqual(['v:爱|ai#recog']);
  });

  it('delete: reauth when the sign-in is old, then everything goes', async () => {
    const d = await device({ wb: true });
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await signIn(d, 'hugo@example.com');
    for (const s of server.sessions.values()) s.at -= 16 * 60000;
    expect(await d.acct.deleteAccount()).toBe('reauth');
    await signIn(d, 'hugo@example.com');
    expect(await d.acct.deleteAccount()).toBe('done');
    expect(server.user('hugo@example.com')).toBeUndefined();
    expect(d.store.getState().account.state).toBe('guest');
    expect(await d.db.kvGet('acctOwner', null)).toBeNull();
    expect(d.store.getState().events).toHaveLength(1);
  });
});

describe('store queues (D5)', () => {
  it('a review or mark bumps both queues in its transaction; renewDeviceId clears them', async () => {
    const d = await device();
    await d.store.recordReview('v:爱|ai#recog', 3, 'reveal', 1000, T0);
    await d.store.setNoteStatus('v:爱|ai', 'st:studying', T0);
    const [dirty, acct, md, amd] = await Promise.all([
      d.store.dirtyMonths(),
      d.store.dirtyAcctMonths('events'),
      d.store.dirtyMarkMonths(),
      d.store.dirtyAcctMonths('marks'),
    ]);
    expect(acct[NOV]).toBe(dirty[NOV]);
    expect(amd[NOV]).toBe(md[NOV]);

    const fresh = await device();
    await fresh.store.queueAcctMonths('events', [NOV]);
    await fresh.db.kvSet('acctSig', { [`events/${NOV}`]: 'x' });
    await fresh.store.renewDeviceId();
    expect(await fresh.store.dirtyAcctMonths('events')).toEqual({});
    expect(await fresh.store.dirtyAcctMonths('marks')).toEqual({});
    expect(await fresh.db.kvGet('acctSig', null)).toBeNull();
  });

  it('a review written by an older app version (only `dirty`) reaches the account through the boot recheck', async () => {
    const d = await device();
    await signIn(d, 'hugo@example.com');
    const now = Date.now();
    const mo = d.db.monthKey(now);
    // An older version in another tab: the event and `dirty` only.
    await d.db.db.events.put({ id: 'old-tab-1', card: 'v:爱|ai#recog', r: 3, t: now, d: 0, m: 'reveal', dev: d.id(), mo });
    await d.db.kvSet('dirty', { [mo]: now });
    expect(await d.store.dirtyAcctMonths('events')).toEqual({});

    const again = await device({ idb: d.idb, storage: d.storage });
    await again.acct.accountSyncNow();
    expect(eventCards('hugo@example.com', again.id(), mo)).toEqual(['v:爱|ai#recog']);
  });
});

describe('boot', () => {
  it('without the backend configured: off, and no connection is used', async () => {
    vi.resetModules();
    Dexie.dependencies.indexedDB = new IDBFactory();
    Dexie.dependencies.IDBKeyRange = IDBKeyRange;
    vi.stubGlobal('localStorage', new MemStorage());
    (await import('../hsk/load')).setHskDataForTests(hskFixture());
    const store = await import('../store');
    (await import('./config')).setAccountEnvForTests({ url: '', key: '', apple: false });
    const client = await import('./client');
    const acct = await import('./index');
    await store.init();
    await acct.startAccount(null);
    expect(store.getState().account).toEqual({ state: 'off' });
    expect(client.connectedAlready()).toBe(false);
    expect(acct.accountConfigured()).toBe(false);
  });

  it('a guest device stays guest and loads nothing', async () => {
    const d = await device();
    expect(d.store.getState().account).toEqual({ state: 'guest' });
    expect(server.calls).toEqual([]);
  });
});
