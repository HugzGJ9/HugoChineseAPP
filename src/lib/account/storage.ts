// Where the account session and the pending Apple/Google sign-in live (localStorage `hz.acct.*`; per device in tests).
// Its own module, without the client or supabase-js: the boot path (reply.ts) reads it.

export const AUTH_KEY = 'hz.acct.auth';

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

/** Tests (via client.ts setConnectionForTests): this storage instead of localStorage (`undefined` = the real one). */
export function setAuthStorageForTests(s: Storage | null | undefined): void {
  testStorage = s;
}
