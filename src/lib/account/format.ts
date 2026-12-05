// What leaves a device for the account (plan 2026-12-05-accounts D2, D3), and how it comes back.
// - Progress rows are the sync files: `body` is exactly what sync.ts encodeEvents/encodeMarks write, and it is read back
//   with decodeEvents/decodeMarks (unknown mark kinds kept, marks with v > 1 refused with MarksTooNewError).
// - Only public HSK progress leaves a device: an event or mark is kept only when its note id is in the HSK book (the
//   HSK ids plus the alias keys). Never: workbook-only ids, Grammar (g:), measure (m:) and synonym (s:) notes, renamed-old
//   ids, the word list, explanations. Settings carry the engine fields plus the prefs `lang` and `acceptBoth`, never
//   `fileName` or `qm.*`.
import type { Settings } from '../db';
import { noteOfCard } from '../engine/schedule';
import type { HskBook } from '../hsk/types';
import { decodeEvents, decodeMarks, encodeEvents, encodeMarks } from '../sync';
import type { ReviewEvent, StatusMark } from '../types';
import type { AccountSettingsBody, EventsBody, MarksBody, ProgressKind } from './types';

/** Note ids whose progress may go to the account: every HSK id and every alias key of the book. */
export function publicWordIds(book: HskBook): Set<string> {
  const ids = new Set<string>();
  for (const n of book.notes) ids.add(n.id);
  for (const k of Object.keys(book.aliases)) ids.add(k);
  return ids;
}

export function filterEvents(events: ReviewEvent[], ids: Set<string>): ReviewEvent[] {
  return events.filter((e) => ids.has(noteOfCard(e.card)));
}

export function filterMarks(marks: StatusMark[], ids: Set<string>): StatusMark[] {
  return marks.filter((m) => ids.has(m.note));
}

export function eventsBody(device: string, month: string, events: ReviewEvent[]): EventsBody {
  return JSON.parse(encodeEvents(device, month, events)) as EventsBody;
}

export function marksBody(device: string, month: string, marks: StatusMark[]): MarksBody {
  return JSON.parse(encodeMarks(device, month, marks)) as MarksBody;
}

/** The body of a progress row: the events or marks sync file of that device and month. */
export function toBody(kind: ProgressKind, device: string, month: string, rows: ReviewEvent[] | StatusMark[]): EventsBody | MarksBody {
  return kind === 'events' ? eventsBody(device, month, rows as ReviewEvent[]) : marksBody(device, month, rows as StatusMark[]);
}

/** A row's events or marks, as from its sync file. Throws like decode* (malformed → Error, newer marks → MarksTooNewError). */
export function fromBody(kind: 'events', body: unknown, device: string): ReviewEvent[];
export function fromBody(kind: 'marks', body: unknown, device: string): StatusMark[];
export function fromBody(kind: ProgressKind, body: unknown, device: string): ReviewEvent[] | StatusMark[];
export function fromBody(kind: ProgressKind, body: unknown, device: string): ReviewEvent[] | StatusMark[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('no body');
  const b = body as { device?: unknown };
  if (b.device !== device) throw new Error('the body belongs to another device');
  const text = JSON.stringify(body);
  return kind === 'events' ? decodeEvents(text, device) : decodeMarks(text, device);
}

// ---------- settings ----------

const ENGINE_NUMBERS = ['newVocab', 'newOther', 'maxReviews', 'retention', 'spreadDays'] as const;
const ENGINE_FLAGS = ['recall', 'listen'] as const;

/** The shared study settings of these settings (D3): never fileName, never qm.* or device prefs. */
export function toAccountSettings(s: Settings): AccountSettingsBody {
  const out: AccountSettingsBody = { v: 1, updatedAt: s.updatedAt };
  for (const k of ENGINE_NUMBERS) if (typeof s[k] === 'number' && Number.isFinite(s[k])) out[k] = s[k];
  for (const k of ENGINE_FLAGS) if (typeof s[k] === 'boolean') out[k] = s[k];
  const p = s.prefs && typeof s.prefs === 'object' && !Array.isArray(s.prefs) ? s.prefs : {};
  const prefs: NonNullable<AccountSettingsBody['prefs']> = {};
  if (p.lang === 'en' || p.lang === 'fr') prefs.lang = p.lang;
  if (typeof p.acceptBoth === 'boolean') prefs.acceptBoth = p.acceptBoth;
  if (Object.keys(prefs).length) out.prefs = prefs;
  return out;
}

/**
 * The settings patch of an account body, for `updateSettings(patch, true)`: the valid fields only, `updatedAt` included,
 * and the shared prefs merged over `current.prefs` (qm.* stay as they are). Null for a body this version can't apply.
 */
export function fromAccountSettings(body: unknown, current: Settings): Partial<Settings> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.v !== 'number' || b.v > 1) return null;
  if (typeof b.updatedAt !== 'number' || !Number.isFinite(b.updatedAt)) return null;
  const patch: Partial<Settings> = { updatedAt: b.updatedAt };
  for (const k of ENGINE_NUMBERS) {
    const v = b[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) patch[k] = v;
  }
  if (typeof patch.retention === 'number' && (patch.retention <= 0 || patch.retention >= 1)) delete patch.retention;
  for (const k of ENGINE_FLAGS) if (typeof b[k] === 'boolean') patch[k] = b[k] as boolean;
  const p = b.prefs && typeof b.prefs === 'object' && !Array.isArray(b.prefs) ? (b.prefs as Record<string, unknown>) : {};
  const prefs: Record<string, unknown> = {};
  if (p.lang === 'en' || p.lang === 'fr') prefs.lang = p.lang;
  if (typeof p.acceptBoth === 'boolean') prefs.acceptBoth = p.acceptBoth;
  if (Object.keys(prefs).length) patch.prefs = { ...(current.prefs ?? {}), ...prefs };
  return patch;
}

/** Whether an account settings body is from a newer app version (not applied, "Update the app"). */
export const settingsTooNew = (body: unknown): boolean =>
  !!body && typeof body === 'object' && typeof (body as { v?: unknown }).v === 'number' && (body as { v: number }).v > 1;

/** A stable signature of a text (FNV-1a, 2 × 32 bits, plus the length). */
export function sig(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 15;
  }
  return `${text.length.toString(36)}.${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}
