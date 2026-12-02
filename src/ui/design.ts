// "Try new design" (Sheets v2, 2026-12-02): a device-only switch (`hz.design2`, never synced or backed up), set from the
// Sheets More menu. On: Sheets shows the two-column rows (hanzi with pinyin under it, meaning on the right), rows grouped
// in status sections, swipe and long-press actions, and the Kai webfont for list hanzi. Off = the app as before.
import { pref, setPref } from '../lib/db';

export const designOn = (): boolean => pref<boolean>('design2', false);

export function setDesign(on: boolean): void {
  setPref('design2', on);
}
