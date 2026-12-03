// Hanzi size of the Sheets list (Settings › Display), device only (`hz.hzsize`, never synced). It sets `--list-hz` on
// <html>; sheets.css sizes the list hanzi and the row height from it. Cards and the word panel keep their own sizes.
import { pref, setPref } from '../lib/db';

export type HanziSize = 's' | 'm' | 'l' | 'xl';
export const HANZI_SIZES: { value: HanziSize; label: string; px: number }[] = [
  { value: 's', label: 'S', px: 26 },
  { value: 'm', label: 'M', px: 32 },
  { value: 'l', label: 'L', px: 38 },
  { value: 'xl', label: 'XL', px: 44 },
];

export function hanziSize(): HanziSize {
  const v = pref<string>('hzsize', 'm');
  return HANZI_SIZES.some((s) => s.value === v) ? (v as HanziSize) : 'm';
}

export function syncHanziSize(): void {
  if (typeof document === 'undefined') return;
  const px = HANZI_SIZES.find((s) => s.value === hanziSize())?.px ?? 32;
  document.documentElement.style.setProperty('--list-hz', `${px}px`);
}

export function setHanziSize(v: HanziSize): void {
  setPref('hzsize', v);
  syncHanziSize();
}
