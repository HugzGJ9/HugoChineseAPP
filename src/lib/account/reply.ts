// The Apple/Google sign-in round trip on the boot path (plan 2026-12-05-accounts D9): `takeAccountReply` takes the reply
// out of the address bar before the router runs, and the pending redirect (localStorage `hz.acct.pending`) remembers the
// route to come back to. Kept apart from auth.ts so the boot bundle holds only this and config.ts; the rest of account/
// loads on demand (and not at all in a build without an account backend).
import { authStorage } from './storage';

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

export function writePending(p: Pending): void {
  try {
    authStorage()?.setItem(PENDING_KEY, JSON.stringify(p));
  } catch {
    // storage unavailable: the route is not restored, the sign-in still works
  }
}

export function clearPending(): void {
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
export const safeRoute = (r: string | undefined): string => (r && /^#\/[^\s]*$/.test(r) ? r : '');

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
