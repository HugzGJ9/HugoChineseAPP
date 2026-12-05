// Account sign-in, start-up and sign-out (plan 2026-12-05-accounts D6–D9, D11).
// - Sign-in: Apple/Google by top-level PKCE redirect to `BASE?acct=1` (MS-1); `takeAccountReply` catches the reply before
//   the router and restores the route saved in localStorage `hz.acct.pending`. Email: a 6-digit code only, no link (a link
//   opens in Safari, which has neither the PKCE verifier nor the Home Screen app's session).
// - Start (`startAccount`, after init(), both modes, never throws): not configured → off; a reply → exchanged; no stored
//   session → guest (or out when kv `acct` says someone was signed in); a session → checked after the first paint.
// - Local progress has one owner (kv acctOwner, D7): signing in to another account is refused and that session dropped.
//   Guest progress merges into the first account (all own months queued, then the other devices' months offered once).
// - Sign-out syncs first and returns `unsaved` when changes couldn't be sent (unless forced). A public device then forgets
//   everything (wipeAll: phones get shared); a `wb` device keeps its data and owner. A session that ends by itself
//   (refresh token revoked or reused, account deleted elsewhere) deletes nothing: state `out`, queues keep filling.
import { db, kvGet, kvSet } from '../db';
import { saveFile } from '../backup';
import { getState, ownMonths, queueAcctMonths, setAccount, wipeAll, type AccountInfo } from '../store';
import { AccountError, isAccountError } from './backend';
import { AUTH_KEY, authStorage, connect, connectedAlready, dropStoredSession, hasStoredSession, type AccountAuth, type AuthUser } from './client';
import { accountConfigured, accountRedirect } from './config';
import {
  OWNER_TEXT,
  accountSyncNow,
  forgetLinkState,
  installAccountTriggers,
  onAccountAuthError,
  queueRecheck,
  resetAccountSync,
  unsavedAccountChanges,
  type AcctRecord,
} from './sync';

export interface AccountReply {
  code?: string;
  error?: string;
  description?: string;
}

const PENDING_KEY = 'hz.acct.pending';
/** A redirect older than this is forgotten. */
const PENDING_LIFE = 3600000;

interface Pending {
  provider: 'apple' | 'google';
  route: string;
  at: number;
}

export const LOST_TEXT = 'You were signed out. Your progress is kept on this device; sign in again to save it to your account.';
export const SAFARI_TEXT = 'This sign-in started in the Home Screen app. Go back to it and use Continue with email.';

// ---------- pending redirect ----------

function readPending(): Pending | null {
  try {
    const raw = authStorage()?.getItem(PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Pending>;
    if ((p.provider !== 'apple' && p.provider !== 'google') || typeof p.at !== 'number') return null;
    return { provider: p.provider, route: typeof p.route === 'string' ? p.route : '', at: p.at };
  } catch {
    return null;
  }
}

function writePending(p: Pending): void {
  try {
    authStorage()?.setItem(PENDING_KEY, JSON.stringify(p));
  } catch {
    // storage unavailable: the route is not restored, the sign-in still works
  }
}

function clearPending(): void {
  try {
    authStorage()?.removeItem(PENDING_KEY);
  } catch {
    // ignore
  }
}

/** An Apple/Google sign-in that left the app and hasn't come back (for "Didn't come back? Use Continue with email"). */
export function pendingSignIn(): { provider: 'apple' | 'google'; at: number } | null {
  const p = readPending();
  if (!p) return null;
  if (Date.now() - p.at > PENDING_LIFE) {
    clearPending();
    return null;
  }
  return { provider: p.provider, at: p.at };
}

/** Only an app route (`#/…`) is restored. */
const safeRoute = (r: string | undefined): string => (r && /^#\/[^\s]*$/.test(r) ? r : '');

/**
 * The Apple/Google reply in the address bar (`?acct=1` with `code` or `error`, in the query or the hash), taken out of it
 * before the router runs; the route saved when the sign-in started comes back. Microsoft's `?code&state` (no `acct=1`)
 * is left alone. Synchronous.
 */
export function takeAccountReply(): AccountReply | null {
  if (typeof location === 'undefined' || !location.search) return null;
  const q = new URLSearchParams(location.search);
  if (q.get('acct') !== '1') return null;
  const hash = location.hash && !location.hash.startsWith('#/') ? new URLSearchParams(location.hash.slice(1)) : new URLSearchParams();
  const get = (k: string) => q.get(k) ?? hash.get(k) ?? undefined;
  const code = get('code');
  const error = get('error');
  const description = get('error_description') ?? get('error_code');
  const pending = readPending();
  clearPending();
  try {
    history.replaceState(null, '', import.meta.env.BASE_URL + safeRoute(pending?.route));
  } catch {
    // keep going: the reply is still handled
  }
  if (!code && !error) return null;
  return { ...(code ? { code } : {}), ...(error ? { error } : {}), ...(description ? { description } : {}) };
}

// ---------- start ----------

let watching = false;
/** When this app last signed out on purpose: the SIGNED_OUT that follows is not a lost session. */
let ownSignOutAt = 0;

function watch(auth: AccountAuth): void {
  if (watching) return;
  watching = true;
  auth.onSignedOut(() => {
    if (Date.now() - ownSignOutAt < 10000) return;
    void sessionLost();
  });
}

/** The session ended by itself (D8): nothing is deleted, the queues keep filling, signing in again sends everything. */
async function sessionLost(): Promise<void> {
  if (hasStoredSession()) return; // signed in again meanwhile (another tab)
  resetAccountSync();
  const saved = await kvGet<AcctRecord | null>('acct', null);
  setAccount({ state: saved ? 'out' : 'guest', ...shown(saved), sync: undefined, message: saved ? LOST_TEXT : undefined }, true);
}

onAccountAuthError(() => {
  void (async () => {
    try {
      const { auth } = await connect();
      if ((await auth.user()) === null) await sessionLost();
    } catch {
      // offline: the next run asks again
    }
  })();
});

const PROVIDERS = ['apple', 'google', 'email'] as const;
function providerOf(p: string | undefined): AccountInfo['provider'] {
  return (PROVIDERS as readonly string[]).includes(p ?? '') ? (p as AccountInfo['provider']) : undefined;
}

/** What the screens show of a saved account. */
function shown(rec: AcctRecord | null): Partial<AccountInfo> {
  if (!rec) return {};
  return { email: rec.email, provider: providerOf(rec.provider), role: rec.role };
}

function replyText(r: AccountReply): string {
  const e = `${r.error ?? ''} ${r.description ?? ''}`;
  if (/access_denied|cancel/i.test(e)) return 'Sign-in was cancelled.';
  if (/provider.*(disabled|not enabled)|unsupported provider/i.test(e)) return 'This sign-in method is not available yet. Use Continue with email.';
  return 'Sign-in did not finish. Try again, or use Continue with email.';
}

function afterPaint(): Promise<void> {
  if (typeof requestAnimationFrame === 'undefined' || typeof document === 'undefined' || document.visibilityState !== 'visible') {
    return new Promise((r) => setTimeout(r, 0));
  }
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      setTimeout(resolve, 0);
    };
    setTimeout(go, 200);
    requestAnimationFrame(go);
  });
}

/** After init(), in both modes; never throws. Loads supabase-js only with a stored session or a sign-in reply. */
export async function startAccount(reply: AccountReply | null): Promise<void> {
  try {
    if (!accountConfigured()) {
      setAccount({ state: 'off' }, true);
      return;
    }
    const saved = await kvGet<AcctRecord | null>('acct', null);
    const last = (await kvGet<number>('acctLast', 0)) || undefined;
    const base: AccountInfo['state'] = saved ? 'out' : 'guest';
    let message: string | undefined;
    if (reply?.error) message = replyText(reply);
    else if (reply?.code) {
      if (!authStorage()?.getItem(`${AUTH_KEY}-code-verifier`)) message = SAFARI_TEXT;
      else {
        try {
          const { auth } = await connect();
          watch(auth);
          const user = await auth.exchange(reply.code);
          await signedIn(user);
          return;
        } catch (e) {
          message = isAccountError(e, 'owner') ? e.message : signInText(e);
        }
      }
    }
    if (!hasStoredSession()) {
      setAccount({ state: base, ...shown(saved), ...(message ? { message } : {}) }, true);
      return;
    }
    // A session: shown as signed in at once (from kv acct), checked after the first screen.
    if (saved) setAccount({ state: 'in', ...shown(saved), sync: 'idle', last, ...(message ? { message } : {}) }, true);
    await afterPaint();
    let user: AuthUser | null;
    try {
      const { auth } = await connect();
      watch(auth);
      user = await auth.user();
    } catch (e) {
      // Offline (or the library didn't load): the saved account stands, the sync retries later.
      if (saved) {
        setAccount({ sync: 'error', message: (e as Error).message });
        // Back online: check the session again (this also watches it from then on).
        if (typeof window !== 'undefined') window.addEventListener('online', () => void startAccount(null), { once: true });
      } else {
        setAccount({ state: 'guest', ...(message ? { message } : {}) }, true);
      }
      return;
    }
    if (!user) {
      setAccount({ state: base, ...shown(saved), ...(saved ? { message: LOST_TEXT } : {}) }, true);
      return;
    }
    await signedIn(user, message);
  } catch (e) {
    setAccount({ message: signInText(e) });
  }
}

function signInText(e: unknown): string {
  if (isAccountError(e)) {
    if (e.kind === 'code') return 'This sign-in could not be completed. Try again.';
    return e.message;
  }
  return 'Sign-in did not finish. Try again, or use Continue with email.';
}

/** A session for `user` exists here: check the owner (D7), record the account, queue, and start syncing. */
async function signedIn(user: AuthUser, message?: string): Promise<void> {
  const owner = await kvGet<string | null>('acctOwner', null);
  const saved = await kvGet<AcctRecord | null>('acct', null);
  if (owner && owner !== user.id) {
    await dropSession();
    setAccount({ state: saved ? 'out' : 'guest', ...shown(saved), sync: 'blocked', message: OWNER_TEXT }, true);
    throw new AccountError('owner', OWNER_TEXT);
  }
  const fresh = saved?.userId !== user.id;
  const rec: AcctRecord = {
    userId: user.id,
    ...(user.email ? { email: user.email } : {}),
    ...(user.provider ? { provider: user.provider } : {}),
    linkedAt: fresh ? Date.now() : saved!.linkedAt,
    ...(!fresh && saved?.role ? { role: saved.role } : {}),
  };
  await db.transaction('rw', db.kv, async () => {
    if (fresh) {
      // A new link: everything is offered again (the account may lack any of it).
      for (const k of ['acctKnown', 'acctSig', 'acctSettingsAt']) await db.kv.delete(k);
      await kvSet('acctFill', true);
    }
    await kvSet('acct', rec);
    if (!owner) await kvSet('acctOwner', user.id);
  });
  if (fresh) {
    await queueAcctMonths('events', await ownMonths('events'));
    await queueAcctMonths('marks', await ownMonths('marks'));
  }
  await queueRecheck();
  resetAccountSync();
  const last = (await kvGet<number>('acctLast', 0)) || undefined;
  setAccount({ state: 'in', ...shown(rec), sync: 'idle', last, ...(message ? { message } : {}) }, true);
  installAccountTriggers();
  void accountSyncNow();
}

// ---------- sign-in ----------

/** Leave for Apple or Google; the reply comes back to `BASE?acct=1` (route = returnTo, else the current one). */
export async function signInWith(provider: 'apple' | 'google', opts: { returnTo?: string } = {}): Promise<void> {
  if (!accountConfigured()) throw new AccountError('unavailable', 'Accounts are not available in this version of the app.');
  writePending({ provider, route: safeRoute(opts.returnTo ?? (typeof location !== 'undefined' ? location.hash : '')), at: Date.now() });
  try {
    const { auth } = await connect();
    const url = await auth.oauthUrl(provider, accountRedirect(), provider === 'google' ? { prompt: 'select_account' } : undefined);
    location.assign(url);
  } catch (e) {
    clearPending();
    throw e;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function sendEmailCode(email: string): Promise<void> {
  if (!accountConfigured()) throw new AccountError('unavailable', 'Accounts are not available in this version of the app.');
  const e = email.trim();
  if (!EMAIL_RE.test(e)) throw new AccountError('code', 'Enter a valid email address.');
  const { auth } = await connect();
  watch(auth);
  await auth.sendOtp(e);
}

/** Sign in with the emailed code. Throws AccountError: `code` (wrong or expired), `owner` (D7), `offline`… */
export async function verifyEmailCode(email: string, code: string): Promise<void> {
  const c = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) throw new AccountError('code', 'The code has 6 digits.');
  const { auth } = await connect();
  watch(auth);
  const user = await auth.verifyOtp(email.trim(), c);
  clearPending();
  await signedIn(user);
}

// ---------- sign-out, delete, export ----------

async function dropSession(): Promise<void> {
  ownSignOutAt = Date.now();
  try {
    if (connectedAlready() || hasStoredSession()) {
      const { auth } = await connect();
      await auth.signOutLocal();
    }
  } catch {
    // offline and the library can't load: the stored session is dropped below
  }
  dropStoredSession();
}

/** Forget the session on this device only (Clear this device calls it before wipeAll). Never throws. */
export async function forgetSessionHere(): Promise<void> {
  await dropSession();
  clearPending();
}

/**
 * Sign out (D8): sync first; `unsaved` when changes couldn't be sent, unless `force`. Then a public device forgets its
 * progress (wipeAll, the app reloads), a `wb` device keeps it and its owner.
 */
export async function signOut(opts: { force?: boolean } = {}): Promise<'done' | 'unsaved'> {
  if (getState().account.state === 'in') {
    try {
      await accountSyncNow();
    } catch {
      // counted below
    }
  }
  if (!opts.force && (await unsavedAccountChanges()) > 0) return 'unsaved';
  await forgetSessionHere();
  await forgetLinkState();
  resetAccountSync();
  if (!getState().wb) {
    await wipeAll();
    return 'done';
  }
  setAccount({ state: 'guest' }, true);
  return 'done';
}

/** Delete the account and everything in it (D11). `reauth` = sign in again first (the last sign-in is too old). */
export async function deleteAccount(): Promise<'done' | 'reauth'> {
  const { backend } = await connect();
  try {
    await backend.deleteAccount();
  } catch (e) {
    if (isAccountError(e, 'reauth')) return 'reauth';
    throw e;
  }
  await forgetSessionHere();
  await forgetLinkState({ owner: true });
  resetAccountSync();
  if (!getState().wb) {
    await wipeAll();
    return 'done';
  }
  setAccount({ state: 'guest' }, true);
  return 'done';
}

function dateStamp(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Everything the account stores, as JSON: the share sheet on iOS, a download elsewhere. */
export async function exportAccountData(): Promise<void> {
  const { backend } = await connect();
  const data = await backend.exportData();
  const name = `hugo-zhongwen-account-${dateStamp(Date.now())}.json`;
  const file = new File([JSON.stringify(data, null, 1) + '\n'], name, { type: 'application/json' });
  try {
    await saveFile(file);
  } catch (e) {
    if ((e as DOMException).name !== 'AbortError') throw e;
  }
}
