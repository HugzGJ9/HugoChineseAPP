// Account backend configuration (plan 2026-12-05-accounts D13): three GitHub repository Variables passed to the build as
// VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY and VITE_APPLE_SIGNIN. They ship in the public bundle (the publishable
// key is meant to). Unset or empty = no account feature: no UI, no supabase chunk, CSP unchanged.

export interface AccountEnv {
  url: string;
  key: string;
  apple: boolean;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function buildEnv(): AccountEnv {
  const env = import.meta.env as Record<string, unknown>;
  const apple = str(env.VITE_APPLE_SIGNIN).toLowerCase();
  return {
    url: str(env.VITE_SUPABASE_URL).replace(/\/+$/, ''),
    key: str(env.VITE_SUPABASE_PUBLISHABLE_KEY),
    apple: apple === '1' || apple === 'true' || apple === 'yes',
  };
}

let override: AccountEnv | null = null;

export function accountEnv(): AccountEnv {
  return override ?? buildEnv();
}

/** Whether this build has an account backend. */
export function accountConfigured(): boolean {
  const e = accountEnv();
  return !!e.url && !!e.key;
}

/** Whether "Continue with Apple" is offered (needs the APPLE_SIGNIN variable, Q1). */
export function appleEnabled(): boolean {
  return accountConfigured() && accountEnv().apple;
}

/** Whether "Continue with email" is offered: off unless the EMAIL_SIGNIN variable is set (Hugo, 2026-12-05: Google
 *  only). `hz.acct.email` = '1' in localStorage turns it on for one browser (e2e, and Hugo's iPhone fallback). */
export function emailEnabled(): boolean {
  if (!accountConfigured()) return false;
  const v = String((import.meta.env as Record<string, unknown>).VITE_EMAIL_SIGNIN ?? '').trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  try {
    return localStorage.getItem('hz.acct.email') === '1';
  } catch {
    return false;
  }
}

/** Where Apple/Google send the sign-in reply: the app's start URL with `?acct=1` (D9). A function: tests have no page. */
export function accountRedirect(): string {
  return new URL(import.meta.env.BASE_URL, location.origin).href + '?acct=1';
}

/** Tests: pretend the build has (or lacks) these variables. `null` = the real ones again. */
export function setAccountEnvForTests(e: AccountEnv | null): void {
  override = e;
}
