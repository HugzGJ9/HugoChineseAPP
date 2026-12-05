// The account library (plan 2026-12-05-accounts §6): screens and main.tsx use only this module. It never imports
// supabase-js statically: the `supabase` chunk loads only with a session, a sign-in reply or an account screen (D1).
import type { AccountInfo } from '../store';

export { accountConfigured, appleEnabled } from './config';
export {
  deleteAccount,
  exportAccountData,
  forgetSessionHere,
  pendingSignIn,
  sendEmailCode,
  signInWith,
  signOut,
  startAccount,
  takeAccountReply,
  verifyEmailCode,
  type AccountReply,
} from './auth';
export { accountSyncNow, nextAccountSync, unsavedAccountChanges } from './sync';
export { enrollTotp, listUsers, mfaState, setUserRole, verifyTotp } from './admin';
export { AccountError, isAccountError, type AccountErrorKind } from './backend';
export type { AccountExport, AdminUserRow, ProgressKind, Role } from './types';
export type { AccountInfo } from '../store';

/** Premium or admin (D10); it gates nothing yet. */
export function isPremium(a: AccountInfo): boolean {
  return a.role === 'premium' || a.role === 'admin';
}
