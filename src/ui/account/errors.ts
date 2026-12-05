import { isAccountError } from '../../lib/account';

/** One plain sentence for each way an account call can fail (shared by the account screens). */
export function errorText(e: unknown): string {
  const kind = isAccountError(e) ? e.kind : null;
  switch (kind) {
    case 'offline':
      return "You're offline. Keep studying; sign in later.";
    case 'unavailable':
      return 'Accounts are not available right now. Try again in a few minutes.';
    case 'code':
      return "That code didn't work. Check it, or ask for a new one.";
    case 'owner':
      return 'This device already holds another account. Clear this device in Settings › Advanced, then sign in.';
    case 'device':
      return 'This device is linked to another account. Clear this device in Settings › Advanced, then sign in.';
    case 'quota':
      return 'Too many tries. Wait a minute and try again.';
    case 'denied':
      return 'Not allowed for this account.';
    case 'auth':
      return 'Your sign-in ended. Sign in again.';
    case 'reauth':
      return 'Sign in again to confirm.';
    default:
      return 'Something went wrong. Try again.';
  }
}

/** The query part of the hash route: `#/signin?reauth=1` → URLSearchParams. */
export function hashQuery(): URLSearchParams {
  const h = location.hash;
  const i = h.indexOf('?');
  return new URLSearchParams(i < 0 ? '' : h.slice(i + 1));
}

export const PROMPTED_KEY = 'hz.acct.prompted';
