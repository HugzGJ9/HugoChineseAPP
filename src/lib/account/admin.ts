// Admin screens' calls (plan 2026-12-05-accounts D10): two-step verification (TOTP → aal2) and the Users list. The
// server checks role admin and aal2 in every admin function (private.require_admin); nothing here is trusted.
import { connect } from './client';
import type { AdminUserRow } from './types';

/** The session's assurance level, and the verified TOTP factor when there is one. */
export async function mfaState(): Promise<{ aal: 'aal1' | 'aal2'; factorId?: string }> {
  const { auth } = await connect();
  const [aal, factors] = await Promise.all([auth.aal(), auth.factors()]);
  const f = factors.find((x) => x.type === 'totp' && x.verified);
  return { aal, ...(f ? { factorId: f.id } : {}) };
}

/** Start a TOTP enrolment (a stale unverified one is removed first): the QR code (data URL), the secret, the factor. */
export async function enrollTotp(): Promise<{ factorId: string; qr: string; secret: string }> {
  const { auth } = await connect();
  for (const f of await auth.factors()) if (f.type === 'totp' && !f.verified) await auth.unenroll(f.id);
  return auth.enrollTotp();
}

/** Challenge and verify a TOTP code: the session becomes aal2. AccountError 'code' for a wrong code. */
export async function verifyTotp(factorId: string, code: string): Promise<void> {
  const { auth } = await connect();
  await auth.challengeAndVerify(factorId, code.replace(/\s+/g, ''));
}

export async function listUsers(): Promise<AdminUserRow[]> {
  const { backend } = await connect();
  return backend.adminListUsers();
}

export async function setUserRole(userId: string, role: 'standard' | 'premium'): Promise<void> {
  const { backend } = await connect();
  await backend.adminSetRole(userId, role);
}
