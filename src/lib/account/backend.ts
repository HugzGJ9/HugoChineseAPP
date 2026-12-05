// The account's data calls (plan 2026-12-05-accounts D1, §6): a thin interface over the Supabase Data API, so the account
// sync is tested on an in-memory fake (fake.ts). Every call either returns or throws an AccountError; a network failure, a
// 5xx or a paused Free project is `offline`/`unavailable`, which the sync treats as "kept on this device" (D15).
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AccountExport,
  AccountSettingsBody,
  AdminUserRow,
  EventsBody,
  MarksBody,
  ProgressKey,
  ProgressKind,
  ProgressRow,
  Role,
} from './types';

export type AccountErrorKind = 'offline' | 'unavailable' | 'auth' | 'denied' | 'quota' | 'reauth' | 'code' | 'owner' | 'device';

export class AccountError extends Error {
  kind: AccountErrorKind;
  constructor(kind: AccountErrorKind, message?: string) {
    super(message ?? defaultMessage(kind));
    this.name = 'AccountError';
    this.kind = kind;
  }
}

function defaultMessage(kind: AccountErrorKind): string {
  switch (kind) {
    case 'offline':
      return "You're offline. Your progress is kept on this device.";
    case 'unavailable':
      return 'The account service is not reachable right now. Your progress is kept on this device.';
    case 'auth':
      return 'Your sign-in has ended. Sign in again to save your progress.';
    case 'denied':
      return 'The account refused this request.';
    case 'quota':
      return 'Your account is full, or too many requests were made. Try again later.';
    case 'reauth':
      return 'Sign in again to confirm it is you.';
    case 'code':
      return 'This code is wrong or has expired.';
    case 'owner':
      return 'This device holds another account’s progress.';
    case 'device':
      return 'Another device in this account uses the same id.';
  }
}

/**
 * Whether `e` is an AccountError (of one of these kinds). By name, not instanceof: a copy of this module (a test's fresh
 * modules) throws errors of its own class.
 */
export function isAccountError(e: unknown, ...kinds: AccountErrorKind[]): e is AccountError {
  if (!(e instanceof Error) || e.name !== 'AccountError' || typeof (e as AccountError).kind !== 'string') return false;
  return !kinds.length || kinds.includes((e as AccountError).kind);
}

/** Whether the error only means "try again later" (nothing is lost meanwhile). */
export const isPassing = (e: unknown): boolean => isAccountError(e, 'offline', 'unavailable');

export interface AccountBackend {
  touch(device: string, claim: string, app: string): Promise<{ role: Role; device: 'ok' | 'taken' }>;
  listProgress(): Promise<ProgressKey[]>;
  readProgress(revs: number[]): Promise<ProgressRow[]>;
  pushProgress(kind: ProgressKind, device: string, month: string, body: EventsBody | MarksBody, claim: string):
    Promise<{ rev: number | null; written: boolean }>;
  readSettings(): Promise<{ rev: number; body: AccountSettingsBody } | null>;
  pushSettings(body: AccountSettingsBody): Promise<number | null>;
  exportData(): Promise<AccountExport>;
  deleteAccount(): Promise<void>;                                      // AccountError 'reauth'
  adminListUsers(): Promise<AdminUserRow[]>;
  adminSetRole(userId: string, role: 'standard' | 'premium'): Promise<void>;
}

/**
 * The AccountError for a Data API reply (`status` 0 = the request never got an answer). SQLSTATEs from the migration:
 * 42501 denied (message `reauth` = sign in again), 54000 quota, 28000 not signed in; PGRST301/PGRST303 = JWT refused.
 */
export function dataError(status: number | undefined, code: string | undefined, message: string | undefined): AccountError {
  const c = code ?? '';
  const m = message ?? '';
  if (!status || (!c && /FetchError|Failed to fetch|NetworkError|Load failed/i.test(m))) return new AccountError('offline');
  if (c === '42501') return /\breauth\b/.test(m) ? new AccountError('reauth') : new AccountError('denied');
  if (c === '54000') return new AccountError('quota');
  if (c === '28000' || c === 'PGRST301' || c === 'PGRST302' || c === 'PGRST303' || status === 401) return new AccountError('auth');
  if (status === 429) return new AccountError('quota');
  // 5xx, a paused project (540) and gateways: nothing to fix here, try again later.
  if (status >= 500) return new AccountError('unavailable');
  if (status === 403) return new AccountError('denied');
  return new AccountError('denied', `The account refused this request (${c || status}).`);
}

interface PgReply<T> {
  data: T | null;
  error: { code?: string; message?: string } | null;
  status: number;
}

function unwrap<T>(r: PgReply<T>): T {
  if (r.error) throw dataError(r.status, r.error.code, r.error.message);
  return r.data as T;
}

async function call<T>(p: PromiseLike<PgReply<T>>): Promise<T> {
  let r: PgReply<T>;
  try {
    r = await p;
  } catch (e) {
    if (isAccountError(e)) throw e;
    throw new AccountError('offline');
  }
  return unwrap(r);
}

/** Rows a list request asks for at once (PostgREST's default cap on Supabase is 1000). */
const PAGE = 1000;
/** Bodies read per request (D15). */
export const READ_BATCH = 50;

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));

/** The real backend: RPCs and selects of supabase/migrations/20261205000000_accounts.sql. */
export function supabaseBackend(client: SupabaseClient): AccountBackend {
  return {
    async touch(device, claim, app) {
      const d = await call(client.rpc('touch_account', { p_device: device, p_claim: claim, p_app: app }));
      const j = (d ?? {}) as { role?: Role; device?: string };
      return { role: j.role ?? 'standard', device: j.device === 'taken' ? 'taken' : 'ok' };
    },
    async listProgress() {
      const out: ProgressKey[] = [];
      for (let from = 0; ; from += PAGE) {
        const page = await call(client.from('progress').select('device,kind,month,rev').order('rev').range(from, from + PAGE - 1));
        const rows = (page ?? []) as { device: string; kind: ProgressKind; month: string; rev: unknown }[];
        for (const r of rows) out.push({ device: r.device, kind: r.kind, month: r.month, rev: num(r.rev) });
        if (rows.length < PAGE) return out;
      }
    },
    async readProgress(revs) {
      const out: ProgressRow[] = [];
      for (let i = 0; i < revs.length; i += READ_BATCH) {
        const part = revs.slice(i, i + READ_BATCH);
        const rows = await call(client.from('progress').select('device,kind,month,rev,body,n,updated_at').in('rev', part));
        for (const r of (rows ?? []) as (ProgressRow & { rev: unknown })[]) out.push({ ...r, rev: num(r.rev) });
      }
      return out;
    },
    async pushProgress(kind, device, month, body, claim) {
      const d = await call(client.rpc('push_progress', { p_device: device, p_kind: kind, p_month: month, p_body: body, p_claim: claim }));
      const j = (d ?? {}) as { rev?: unknown; written?: boolean };
      return { rev: j.rev == null ? null : num(j.rev), written: !!j.written };
    },
    async readSettings() {
      const row = await call(client.from('account_settings').select('rev,body').maybeSingle());
      const r = row as { rev: unknown; body: AccountSettingsBody } | null;
      return r ? { rev: num(r.rev), body: r.body } : null;
    },
    async pushSettings(body) {
      const d = await call(client.rpc('push_settings', { p_body: body }));
      return d == null ? null : num(d);
    },
    async exportData() {
      return (await call(client.rpc('export_my_data'))) as AccountExport;
    },
    async deleteAccount() {
      await call(client.rpc('delete_my_account'));
    },
    async adminListUsers() {
      const rows = await call(client.rpc('admin_list_users'));
      return ((rows ?? []) as AdminUserRow[]).map((r) => ({ ...r, devices: num(r.devices), docs: num(r.docs), bytes: num(r.bytes) }));
    },
    async adminSetRole(userId, role) {
      await call(client.rpc('admin_set_role', { p_user: userId, p_role: role }));
    },
  };
}
