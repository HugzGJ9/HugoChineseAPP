// Account sync (plan 2026-12-05-accounts D2–D6): the account is one more sync channel next to OneDrive/GitHub. IndexedDB
// stays the truth; the account may be offline or paused, and nothing is lost meanwhile (the queues wait).
// One run (`accountSyncNow`, Web Lock `hz-acct` across tabs):
//   0. touch: the account row and this install's claim on the device id (D6). `taken` → a new id when this device has no
//      reviews or marks yet, else blocked with sync.ts's message, and nothing is written.
//   1. pull: every progress row of another device whose rev is new, read in batches of 50 and merged like a sync file
//      (authoritative for its device and month: undo propagates, ids are never rewritten) under the file sync's lock
//      `hz-sync`, then one rebuildAll(). Never this device's rows, never a device the file sync has seen (kv
//      acctFileDevices, grow-only, D4). A bad row is a warning and its rev is not recorded; marks of a newer format set
//      `updateNeeded`. Settings only where no sync target exists, newest updatedAt wins.
//   2. push, once the whole HSK book is loaded (a month pushed against a partial book would delete rows elsewhere): the
//      queued months of this device (kv acctDirty / acctMarksDirty), public HSK ids only (format.ts), skipped when the
//      body's signature is unchanged or it is empty and the account has none; then once after a sign-in the other
//      devices' months the account lacks (kv acctFill, insert-only on the server); then settings when newer.
// Failures back off like sync.ts (backoffDelay). Offline or a paused project: "kept on this device".
import { db, kvGet, kvSet, monthKey } from '../db';
import { logWarning } from '../devlog';
import {
  clearAcctDirty,
  dirtyAcctMonths,
  foreignMonths,
  getState,
  hasOwnEvents,
  mergeDeviceEvents,
  mergeDeviceMarks,
  onLocalChange,
  ownMonthEvents,
  ownMonthMarks,
  queueAcctMonths,
  rebuildAll,
  renewDeviceId,
  setAccount,
  updateSettings,
  whenHskLoaded,
} from '../store';
import { MarksTooNewError, backoffDelay, syncTarget } from '../sync';
import { AccountError, READ_BATCH, isAccountError, isPassing, type AccountBackend } from './backend';
import { connect } from './client';
import { filterEvents, filterMarks, fromAccountSettings, fromBody, publicWordIds, settingsTooNew, sig, toAccountSettings, toBody } from './format';
import type { ProgressKey, ProgressKind, ProgressRow, Role } from './types';

declare const __APP_VERSION__: string;
const APP_VERSION = (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev').slice(0, 40);

/** kv `acct`: the account signed in here (removed by a chosen sign-out, kept when the session is lost). */
export interface AcctRecord {
  userId: string;
  email?: string;
  provider?: string;
  linkedAt: number;
  /** Last role the account reported (shown before the first touch of a start). */
  role?: Role;
}

const KINDS: readonly ProgressKind[] = ['events', 'marks'];
const DEVICE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Any sync file that belongs to one device (= sync.ts DEVICE_OF): its id. */
const DEVICE_OF = /^(?:devices\/([A-Za-z0-9_-]+)\.json|(?:events|marks|explain)\/([A-Za-z0-9_-]+)\/)/;
const rowKey = (k: { kind: ProgressKind; device: string; month: string }) => `${k.kind}/${k.device}/${k.month}`;

export const OFFLINE_TEXT = "You're offline. Your progress is kept on this device and saved to your account later.";

// ---------- small helpers ----------

/** This install's claim on its device id (D6): a random uuid, kept until Clear this device. */
export async function claimOf(): Promise<string> {
  let c = await kvGet<string>('acctClaim', '');
  if (!c) {
    c = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : fallbackUuid();
    await kvSet('acctClaim', c);
  }
  return c;
}

function fallbackUuid(): string {
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The device ids the file sync has seen (D4), grown from the paths in kv syncShas/syncTags. Never shrinks. */
export async function refreshFileDevices(): Promise<Set<string>> {
  const [have, shas, tags] = await Promise.all([
    kvGet<string[]>('acctFileDevices', []),
    kvGet<Record<string, string>>('syncShas', {}),
    kvGet<Record<string, string>>('syncTags', {}),
  ]);
  const set = new Set(Array.isArray(have) ? have : []);
  const n = set.size;
  for (const path of [...Object.keys(shas ?? {}), ...Object.keys(tags ?? {})]) {
    const m = DEVICE_OF.exec(path);
    if (m) set.add(m[1] ?? m[2]);
  }
  if (set.size !== n) await kvSet('acctFileDevices', [...set].sort());
  return set;
}

/** Queue the current and the previous month (D5): an older app version in another tab bumps only `dirty`. */
export async function queueRecheck(now = Date.now()): Promise<void> {
  const d = new Date(now);
  const months = [monthKey(now), monthKey(new Date(d.getFullYear(), d.getMonth() - 1, 15).getTime())];
  for (const k of KINDS) await queueAcctMonths(k, months);
}

/** Changes not in the account yet: queued months of this device, plus the settings when newer. */
export async function unsavedAccountChanges(): Promise<number> {
  let n = 0;
  for (const k of KINDS) n += Object.keys(await dirtyAcctMonths(k)).length;
  const at = await kvGet<number>('acctSettingsAt', 0);
  if ((getState().settings.updatedAt ?? 0) > at) n++;
  return n;
}

function lock(name: string, fn: () => Promise<void>): Promise<void> {
  const locks = typeof navigator !== 'undefined' ? (navigator as { locks?: LockManager }).locks : undefined;
  if (!locks?.request) return fn();
  return locks.request(name, fn) as Promise<void>;
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

function warn(report: Report, msg: string): void {
  report.warnings.push(msg);
  logWarning('sync', `Account: ${msg}`);
}

interface Report {
  warnings: string[];
  updateNeeded: boolean;
}

// ---------- one run ----------

let running: Promise<void> | null = null;
let again = false;
let pendingLocal = false;
let failures = 0;
let retryAt = 0;
/** The user this start has touched (D6), and whether the device id problem stopped the sync. */
let touched: string | null = null;
let blocked = false;

/** When automatic account syncs resume after a failure (0 = no back-off). */
export function nextAccountSync(): number {
  return retryAt;
}

/** Forget this start's touch, block and back-off (a sign-in, a sign-out, a lost session). */
export function resetAccountSync(): void {
  touched = null;
  blocked = false;
  failures = 0;
  retryAt = 0;
}

/** Pull the account's rows of the other devices, then push this device's changes. Safe to call at any time. */
export function accountSyncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await lock('hz-acct', syncOnce);
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function syncOnce(): Promise<void> {
  if (getState().account.state !== 'in' || blocked) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    setAccount({ sync: 'error', message: OFFLINE_TEXT });
    return;
  }
  const hadLocal = pendingLocal;
  pendingLocal = false;
  setAccount({ sync: 'running' });
  const report: Report = { warnings: [], updateNeeded: false };
  try {
    const rec = await kvGet<AcctRecord | null>('acct', null);
    if (!rec) return void setAccount({ sync: 'idle' });
    const owner = await kvGet<string | null>('acctOwner', null);
    if (owner && owner !== rec.userId) throw new AccountError('owner', OWNER_TEXT);
    const { backend } = await connect();
    await ensureTouched(backend, rec);
    const listing = await backend.listProgress();
    const known = await kvGet<Record<string, number>>('acctKnown', {});
    await pull(backend, listing, known, report);
    await push(backend, listing, known, report);
    const last = Date.now();
    await kvSet('acctLast', last);
    failures = 0;
    retryAt = 0;
    setAccount({ sync: 'idle', last, message: undefined, updateNeeded: report.updateNeeded || undefined });
  } catch (e) {
    pendingLocal ||= hadLocal;
    if (isAccountError(e, 'device', 'owner')) {
      blocked = true;
      setAccount({ sync: 'blocked', message: e.message });
      logWarning('sync', `Account: ${e.message}`);
      return;
    }
    failures++;
    retryAt = Date.now() + backoffDelay(failures);
    if (isAccountError(e, 'auth')) touched = null;
    const message = isPassing(e) ? (e as AccountError).message : why(e);
    setAccount({ sync: 'error', message, updateNeeded: report.updateNeeded || undefined });
    if (!isPassing(e)) logWarning('sync', `Account: ${message}`);
    if (isAccountError(e, 'auth')) for (const h of authHooks) h();
  }
}

const authHooks: (() => void)[] = [];
/** Called when a data call says the session is no longer valid (auth.ts checks whether it ended). */
export function onAccountAuthError(f: () => void): void {
  authHooks.push(f);
}

export const OWNER_TEXT =
  'This device holds the progress of another account, so this sign-in was stopped. Sign in with that account, or use Settings › Advanced › Clear this device first.';

/** The account row and this install's claim on its device id (D6), once per start and user. */
async function ensureTouched(backend: AccountBackend, rec: AcctRecord): Promise<void> {
  if (touched === rec.userId) return;
  const claim = await claimOf();
  for (let tries = 0; tries < 3; tries++) {
    const me = getState().device;
    const r = await backend.touch(me, claim, APP_VERSION);
    if (r.device === 'ok') {
      touched = rec.userId;
      if (r.role !== rec.role) await kvSet('acct', { ...rec, role: r.role } satisfies AcctRecord);
      setAccount({ role: r.role });
      return;
    }
    // Another install holds this id: a device with nothing under it takes a new one; otherwise the two logs would mix.
    if (await hasOwnEvents()) {
      throw new AccountError(
        'device',
        `Another device in this account already uses the id ${me}. Saving would mix the two review logs, so it was stopped. Export your progress, then clear this device and sign in again.`,
      );
    }
    await renewDeviceId();
  }
  throw new AccountError('device', 'This device could not get an id of its own in your account. Try again later.');
}

async function pull(backend: AccountBackend, listing: ProgressKey[], known: Record<string, number>, report: Report): Promise<void> {
  const me = getState().device;
  const fileDevs = await refreshFileDevices();
  const want = listing
    .filter((k) => k.device !== me && !fileDevs.has(k.device) && known[rowKey(k)] !== k.rev)
    // Reviews before marks, oldest months first (the order changes nothing; it keeps runs comparable).
    .sort((a, b) => (a.kind === b.kind ? (a.month < b.month ? -1 : a.month > b.month ? 1 : a.device < b.device ? -1 : 1) : a.kind === 'events' ? -1 : 1));
  for (let i = 0; i < want.length; i += READ_BATCH) {
    const rows = await backend.readProgress(want.slice(i, i + READ_BATCH).map((k) => k.rev));
    await lock('hz-sync', () => mergeRows(rows, known, report));
  }

  // Settings: only where no file sync decides them (D4); the newest updatedAt wins.
  if (await syncTarget()) return;
  const s = await backend.readSettings();
  if (!s || known.settings === s.rev) return;
  if (settingsTooNew(s.body)) {
    report.updateNeeded = true;
    warn(report, 'Update the app to read your account’s study settings: they were saved by a newer version.');
    return;
  }
  const cur = getState().settings;
  const patch = fromAccountSettings(s.body, cur);
  if (!patch) {
    warn(report, 'The study settings in your account could not be read.');
    return;
  }
  if ((patch.updatedAt ?? 0) > (cur.updatedAt ?? 0)) {
    await updateSettings(patch, true);
    await kvSet('acctSettingsAt', patch.updatedAt);
  }
  known.settings = s.rev;
  await kvSet('acctKnown', known);
}

/** Merge rows like sync files, under the file sync's lock; the skip set is read again inside it (D4). */
async function mergeRows(rows: ProgressRow[], known: Record<string, number>, report: Report): Promise<void> {
  const me = getState().device;
  const skip = await refreshFileDevices();
  let merged = false;
  try {
    for (const row of rows) {
      if (row.device === me || skip.has(row.device) || !DEVICE_RE.test(row.device) || !MONTH_RE.test(row.month)) continue;
      const what = `${row.kind === 'events' ? 'Reviews' : 'Word statuses'} ${row.month} of ${row.device}`;
      try {
        if ((row.body as { month?: unknown } | null)?.month !== row.month) throw new Error('the body belongs to another month');
        if (row.kind === 'events') {
          if (await mergeDeviceEvents(row.device, row.month, fromBody('events', row.body, row.device), { rebuild: false })) merged = true;
        } else if (row.kind === 'marks') {
          if (await mergeDeviceMarks(row.device, row.month, fromBody('marks', row.body, row.device), { rebuild: false })) merged = true;
        } else {
          continue;
        }
        known[rowKey(row)] = row.rev;
      } catch (e) {
        if (e instanceof MarksTooNewError) {
          // Neither applied nor recorded: read again once this app is updated.
          report.updateNeeded = true;
          warn(report, `Update the app to read the word statuses ${row.month} of ${row.device}: they were saved by a newer version.`);
        } else {
          warn(report, `${what} could not be read (${why(e)}). It is tried again at the next sync.`);
        }
      }
    }
  } finally {
    if (merged) rebuildAll();
    await kvSet('acctKnown', known);
  }
}

/** Whether every HSK list is loaded (D3): pushing against a partial book would drop rows of the other levels. */
async function bookComplete(): Promise<boolean> {
  await whenHskLoaded();
  const s = getState();
  return !!s.hsk && s.hskState === 'ok' && s.hskPending.length === 0;
}

async function push(backend: AccountBackend, listing: ProgressKey[], known: Record<string, number>, report: Report): Promise<void> {
  if (!(await bookComplete())) {
    if (getState().hskState === 'error') warn(report, 'The HSK lists did not load, so nothing was saved to your account. It is tried again later.');
    return;
  }
  const s = getState();
  const ids = publicWordIds(s.hsk!);
  const me = s.device;
  const claim = await claimOf();
  const has = new Set(listing.map(rowKey));
  const sigs = await kvGet<Record<string, string>>('acctSig', {});

  // 1. This device's queued months.
  for (const kind of KINDS) {
    for (const [month, stamp] of Object.entries(await dirtyAcctMonths(kind))) {
      if (!MONTH_RE.test(month)) {
        await clearAcctDirty(kind, month, stamp);
        continue;
      }
      const rows = kind === 'events' ? filterEvents(await ownMonthEvents(month), ids) : filterMarks(await ownMonthMarks(month), ids);
      const key = `${kind}/${me}/${month}`;
      const body = toBody(kind, me, month, rows);
      const sg = sig(JSON.stringify(body));
      const sk = `${kind}/${month}`;
      const inAccount = has.has(key);
      // Unchanged since the last push, or nothing to send and nothing to replace.
      if ((sigs[sk] === sg && inAccount) || (!rows.length && !inAccount)) {
        await clearAcctDirty(kind, month, stamp);
        continue;
      }
      const r = await backend.pushProgress(kind, me, month, body, claim);
      if (!r.written) throw new AccountError('device', `Another install holds this device’s id (${me}) in your account, so nothing more is saved from here. Clear this device and sign in again.`);
      sigs[sk] = sg;
      await kvSet('acctSig', sigs);
      has.add(key);
      if (r.rev != null) known[key] = r.rev;
      await clearAcctDirty(kind, month, stamp);
    }
  }

  // 2. Once after a sign-in: the other devices' months this device holds and the account lacks (insert-only, D6).
  if (await kvGet<boolean>('acctFill', false)) {
    const foreign = await foreignMonths();
    for (const kind of KINDS) {
      const map = kind === 'events' ? foreign.events : foreign.marks;
      for (const [dm, list] of [...map].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const [dev, month] = dm.split('/');
        if (dev === me || !DEVICE_RE.test(dev) || !MONTH_RE.test(month) || has.has(`${kind}/${dev}/${month}`)) continue;
        const rows = kind === 'events' ? filterEvents(list as Parameters<typeof filterEvents>[0], ids) : filterMarks(list as Parameters<typeof filterMarks>[0], ids);
        if (!rows.length) continue;
        await backend.pushProgress(kind, dev, month, toBody(kind, dev, month, rows), claim);
        has.add(`${kind}/${dev}/${month}`);
      }
    }
    await kvSet('acctFill', false);
  }

  // 3. Settings changed here since the last push (the account keeps newer ones).
  const st = getState().settings;
  const at = await kvGet<number>('acctSettingsAt', 0);
  if ((st.updatedAt ?? 0) > at) {
    const rev = await backend.pushSettings(toAccountSettings(st));
    await kvSet('acctSettingsAt', st.updatedAt);
    // Kept: the account holds newer settings, read them at the next pull.
    if (rev == null) delete known.settings;
    else known.settings = rev;
  }
  await kvSet('acctKnown', known);
}

// ---------- when to sync ----------

let installed = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Sync 20 s after a local change, when back online, when the app becomes visible, and every 10 minutes. Once. */
export function installAccountTriggers(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;
  const since = () => Date.now() - (getState().account.last ?? 0);
  const auto = () => {
    if (Date.now() >= retryAt) void accountSyncNow();
  };
  onLocalChange(() => {
    pendingLocal = true;
    clearTimeout(timer);
    timer = setTimeout(auto, 20000);
  });
  window.addEventListener('online', () => {
    retryAt = 0;
    void accountSyncNow();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (pendingLocal) auto();
    } else if (since() > 60000) {
      auto();
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && (pendingLocal || since() > 10 * 60000)) auto();
  }, 60000);
}

/** Account keys of this device that belong to one sign-in (dropped by a chosen sign-out or a deleted account). */
export async function forgetLinkState(opts: { owner?: boolean } = {}): Promise<void> {
  await db.transaction('rw', db.kv, async () => {
    for (const k of ['acct', 'acctKnown', 'acctSig', 'acctSettingsAt', 'acctFill', 'acctLast']) await db.kv.delete(k);
    if (opts.owner) await db.kv.delete('acctOwner');
  });
}
