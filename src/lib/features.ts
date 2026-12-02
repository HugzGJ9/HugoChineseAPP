// The workbook switch (plan 2026-12-02-hsk30-lists D9): a device-only localStorage pref `hz.wb`. Off = the public app
// (HSK lists only: no workbook sheets, Grammar, sync, Microsoft or PC folder; main.tsx starts none of their code). On =
// Hugo's app, with his sheets after the HSK tabs.
// - Not shared, not backed up: the key is in neither SHARED_PREFS nor DEVICE_PREFS (db.ts), so settings.json and backup
//   files never carry it, and sync or a restore never writes it. "Clear this device" (wipeAll) removes it with every hz.*.
// - Unset: on only when the device already holds workbook data (kv vocabMeta, a GitHub sync link, OneDrive as sync
//   target, or a Microsoft sign-in); it is then saved as true, so it stays on.
// - Turned on by the About gesture or by opening a link page; changing it reloads the app.
// This is hiding, not security.
import { kvGet, pref, setPref } from './db';

const KEY = 'wb';
/** = sync.ts SYNC_TARGET_KEY (features.test.ts checks it); not imported, to keep sync.ts out of this module's imports. */
export const TARGET_KEY = 'syncTarget';

/** The stored switch: true, false, or null when unset (or unreadable). */
export function workbookPref(): boolean | null {
  const v = pref<unknown>(KEY, null);
  return typeof v === 'boolean' ? v : null;
}

/** Whether this device holds workbook data: a word list, a sync link or target, or a Microsoft sign-in. */
async function hasWorkbookData(): Promise<boolean> {
  const [meta, link, target, auth] = await Promise.all([
    kvGet<unknown>('vocabMeta', null),
    kvGet<unknown>('syncLink', null),
    kvGet<unknown>(TARGET_KEY, null),
    kvGet<unknown>('msAuth', null),
  ]);
  return !!meta || !!link || target === 'onedrive' || !!auth;
}

/** The switch for this start: the stored value, else on when the device holds workbook data (then saved as on). */
export async function resolveWorkbookSwitch(): Promise<boolean> {
  const p = workbookPref();
  if (p !== null) return p;
  if (!(await hasWorkbookData())) return false;
  setPref(KEY, true);
  return true;
}

/** Save the switch; the app reloads (default) so main.tsx starts or skips the workbook code. */
export function setWorkbookSwitch(on: boolean, opts: { reload?: boolean } = {}): void {
  setPref(KEY, on);
  if (opts.reload !== false && typeof location !== 'undefined') location.reload();
}
