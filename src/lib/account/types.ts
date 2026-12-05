// Server rows of the account backend (plan .claude/plans/2026-12-05-accounts.md §4.1), a mirror of
// supabase/migrations/20261205000000_accounts.sql. Additive only: never drop or rename a field a released app reads.

export type Role = 'standard' | 'premium' | 'admin';
export type ProgressKind = 'events' | 'marks';
/** The events sync file exactly as encodeEvents writes it (no `v`). */
export interface EventsBody { device: string; month: string; fields: string[]; events: unknown[][] }
/** The marks sync file exactly as encodeMarks writes it. */
export interface MarksBody { device: string; month: string; v: number; fields: string[]; marks: unknown[][] }
export interface AccountRow {
  user_id: string; email: string | null; provider: string | null; role: Role;
  created_at: string; last_seen: string; role_set_at: string | null; role_set_by: string | null;
}
export interface DeviceRow { user_id: string; device: string; claim: string; app: string | null; first_seen: string; last_seen: string }
export interface ProgressKey { device: string; kind: ProgressKind; month: string; rev: number }
export interface ProgressRow extends ProgressKey { body: EventsBody | MarksBody; n: number; updated_at: string }
/** Shared study settings (D3). A body with v > 1 is not applied. */
export interface AccountSettingsBody {
  v: 1; updatedAt: number;
  newVocab?: number; newOther?: number; maxReviews?: number; retention?: number; spreadDays?: number;
  recall?: boolean; listen?: boolean;
  prefs?: { lang?: 'en' | 'fr'; acceptBoth?: boolean };
}
export interface AdminUserRow {
  user_id: string; email: string | null; provider: string | null; role: Role;
  created_at: string; last_seen: string; devices: number; docs: number; bytes: number;
}
export interface AccountExport {
  format: 'hugo-zhongwen-account'; version: 1; exportedAt: string;
  account: Omit<AccountRow, 'role_set_by'> | null;
  devices: Omit<DeviceRow, 'claim' | 'user_id'>[];
  settings: AccountSettingsBody | null;
  progress: { device: string; kind: ProgressKind; month: string; updatedAt: string; data: EventsBody | MarksBody }[];
}
