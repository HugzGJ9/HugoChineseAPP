// The Supabase client, loaded on demand (plan 2026-12-05-accounts D1, D9). `@supabase/supabase-js` is imported only
// dynamically (chunk `supabase`): it loads when the device holds a session, gets a sign-in reply, or an account screen
// asks for it. Guests and the boot path never load it.
// Session: localStorage `hz.acct.auth` (+ `-code-verifier`), the supabase-js default storage under our key. supabase-js
// refreshes it (1 h access tokens, single-use rotating refresh tokens, cross-tab lock). Never synced or backed up
// (collectPrefs only takes known preference keys); Clear this device removes it with every hz.* key.
// `AccountAuth` is the narrow part of supabase-js the app uses, so the tests run on fake.ts without the library.
import type { SupabaseClient } from '@supabase/supabase-js';
import { accountEnv } from './config';
import { AccountError, isAccountError, supabaseBackend, type AccountBackend, type AccountErrorKind } from './backend';

export const AUTH_KEY = 'hz.acct.auth';

export interface AuthUser {
  id: string;
  email?: string;
  /** apple | google | email (app_metadata.provider). */
  provider?: string;
}

export interface AccountAuth {
  /** The stored session's user, refreshed when needed; null without a session. Throws AccountError (offline…). */
  user(): Promise<AuthUser | null>;
  /** Redeem a PKCE sign-in reply (the verifier is in storage). */
  exchange(code: string): Promise<AuthUser>;
  /** The provider's sign-in page (the PKCE verifier is saved in storage first). */
  oauthUrl(provider: 'apple' | 'google', redirectTo: string, query?: Record<string, string>): Promise<string>;
  sendOtp(email: string): Promise<void>;
  verifyOtp(email: string, code: string): Promise<AuthUser>;
  /** Forget the session on this device only (scope local); the stored session is gone afterwards, even offline. */
  signOutLocal(): Promise<void>;
  /** Called when the session ends (signed out here, in another tab, or refused by the server). */
  onSignedOut(cb: () => void): void;
  aal(): Promise<'aal1' | 'aal2'>;
  factors(): Promise<{ id: string; type: string; verified: boolean }[]>;
  enrollTotp(): Promise<{ factorId: string; qr: string; secret: string }>;
  unenroll(factorId: string): Promise<void>;
  challengeAndVerify(factorId: string, code: string): Promise<void>;
}

export interface Connection {
  auth: AccountAuth;
  backend: AccountBackend;
}

// ---------- storage ----------

let testStorage: Storage | null | undefined;

/** Where the session and the pending sign-in live (localStorage; per device in tests). */
export function authStorage(): Storage | null {
  if (testStorage !== undefined) return testStorage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Whether a session is stored here, without loading the library. */
export function hasStoredSession(): boolean {
  try {
    return !!authStorage()?.getItem(AUTH_KEY);
  } catch {
    return false;
  }
}

/** Remove the stored session and PKCE verifier (after a local sign-out that could not reach the server). */
export function dropStoredSession(): void {
  const s = authStorage();
  try {
    if (!s) return;
    // The session, the PKCE verifiers (`-code-verifier`, `-flow-…`, `-flows-…`) and any other key of the library.
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) keys.push(s.key(i) ?? '');
    for (const k of keys) if (k === AUTH_KEY || k.startsWith(`${AUTH_KEY}-`)) s.removeItem(k);
  } catch {
    // storage unavailable
  }
}

// ---------- errors ----------

interface AuthErrorLike {
  name?: string;
  message?: string;
  status?: number;
  code?: string;
}

/** The AccountError for a supabase-js auth error. `fallback` for the 4xx replies a call expects (a wrong code…). */
export function authError(e: unknown, fallback: AccountErrorKind = 'denied'): AccountError {
  if (isAccountError(e)) return e;
  const x = (e ?? {}) as AuthErrorLike;
  const code = x.code ?? '';
  if (x.name === 'AuthRetryableFetchError' || (!x.status && !code)) return new AccountError('offline');
  if (x.status === 429 || /rate_limit/.test(code)) return new AccountError('quota', 'Too many attempts. Wait a minute, then try again.');
  if (/provider_disabled|otp_disabled|signup_disabled|email_address_not_authorized/.test(code)) {
    return new AccountError('unavailable', 'This sign-in method is not available yet.');
  }
  if (x.status != null && x.status >= 500) return new AccountError('unavailable');
  if (/otp_expired|invalid_credentials|bad_code_verifier|flow_state/.test(code) || x.status === 403) return new AccountError(fallback);
  if (x.status === 401 || /session_not_found|refresh_token/.test(code)) return new AccountError('auth');
  return new AccountError(fallback);
}

// ---------- the library ----------

let client: Promise<SupabaseClient> | null = null;

/** The Supabase client (loads the `supabase` chunk once). Throws AccountError 'offline' when the chunk can't load. */
export function getClient(): Promise<SupabaseClient> {
  if (!client) {
    const { url, key } = accountEnv();
    client = import('@supabase/supabase-js').then((m) =>
      m.createClient(url, key, {
        auth: {
          flowType: 'pkce',
          storage: authStorage() ?? undefined,
          storageKey: AUTH_KEY,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      }),
    );
    client.catch(() => {
      client = null;
    });
  }
  return client.catch(() => {
    throw new AccountError('offline');
  });
}

function userOf(u: { id: string; email?: string; app_metadata?: { provider?: string } } | null | undefined): AuthUser {
  if (!u) throw new AccountError('auth');
  return { id: u.id, ...(u.email ? { email: u.email } : {}), ...(u.app_metadata?.provider ? { provider: u.app_metadata.provider } : {}) };
}

function supabaseAuth(c: SupabaseClient): AccountAuth {
  const a = c.auth;
  return {
    async user() {
      const { data, error } = await a.getSession();
      if (error) throw authError(error, 'auth');
      return data.session ? userOf(data.session.user) : null;
    },
    async exchange(code) {
      const { data, error } = await a.exchangeCodeForSession(code);
      if (error) throw authError(error, 'code');
      return userOf(data.session?.user ?? data.user);
    },
    async oauthUrl(provider, redirectTo, query) {
      const { data, error } = await a.signInWithOAuth({ provider, options: { redirectTo, skipBrowserRedirect: true, queryParams: query } });
      if (error || !data.url) throw authError(error, 'unavailable');
      return data.url;
    },
    async sendOtp(email) {
      const { error } = await a.signInWithOtp({ email, options: { shouldCreateUser: true } });
      if (error) throw authError(error, 'unavailable');
    },
    async verifyOtp(email, code) {
      const { data, error } = await a.verifyOtp({ email, token: code, type: 'email' });
      if (error) throw authError(error, 'code');
      return userOf(data.session?.user ?? data.user);
    },
    async signOutLocal() {
      try {
        await a.signOut({ scope: 'local' });
      } catch {
        // offline: the session is dropped below anyway
      }
      // signOut keeps the session when the server can't be reached: this device forgets it all the same.
      if (hasStoredSession()) dropStoredSession();
    },
    onSignedOut(cb) {
      a.onAuthStateChange((event) => {
        // Never call the library from inside its callback (it holds the auth lock).
        if (event === 'SIGNED_OUT') setTimeout(cb, 0);
      });
    },
    async aal() {
      const { data, error } = await a.mfa.getAuthenticatorAssuranceLevel();
      if (error) throw authError(error, 'auth');
      return data.currentLevel === 'aal2' ? 'aal2' : 'aal1';
    },
    async factors() {
      const { data, error } = await a.mfa.listFactors();
      if (error) throw authError(error, 'auth');
      return data.all.map((f) => ({ id: f.id, type: f.factor_type, verified: f.status === 'verified' }));
    },
    async enrollTotp() {
      const { data, error } = await a.mfa.enroll({ factorType: 'totp', friendlyName: `Hugo 中文 ${Date.now().toString(36)}` });
      if (error) throw authError(error, 'unavailable');
      return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
    },
    async unenroll(factorId) {
      const { error } = await a.mfa.unenroll({ factorId });
      if (error) throw authError(error, 'denied');
    },
    async challengeAndVerify(factorId, code) {
      const { error } = await a.mfa.challengeAndVerify({ factorId, code });
      if (error) throw authError(error, 'code');
    },
  };
}

/** The library may also throw (a network failure, a malformed token): every call then fails with an AccountError. */
function guarded(a: AccountAuth): AccountAuth {
  const out = { ...a };
  for (const k of Object.keys(a) as (keyof AccountAuth)[]) {
    if (k === 'onSignedOut') continue;
    const f = a[k] as (...args: unknown[]) => Promise<unknown>;
    (out as Record<string, unknown>)[k] = async (...args: unknown[]) => {
      try {
        return await f(...args);
      } catch (e) {
        throw authError(e, 'unavailable');
      }
    };
  }
  return out;
}

let testConn: Connection | null = null;
let conn: Promise<Connection> | null = null;

/** Auth and data calls (loads the library on first use). */
export function connect(): Promise<Connection> {
  if (testConn) return Promise.resolve(testConn);
  if (!conn) {
    conn = getClient().then((c) => ({ auth: guarded(supabaseAuth(c)), backend: supabaseBackend(c) }));
    conn.catch(() => {
      conn = null;
    });
  }
  return conn;
}

/** Whether the library (or a test connection) is loaded already. */
export function connectedAlready(): boolean {
  return !!testConn || !!conn;
}

/** Tests: use this connection and storage instead of supabase-js and localStorage (`null` = back to the real ones). */
export function setConnectionForTests(c: Connection | null, storage?: Storage | null): void {
  testConn = c;
  testStorage = c ? (storage ?? null) : undefined;
}
