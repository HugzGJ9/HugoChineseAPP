// Sheets: swipe a row to move its status one step (2026-12-04). Right-to-left = up (Not studied / Not known → Studying →
// Mastered), left-to-right = down (Mastered → Studying → Not known). Letting go past the threshold commits at once, no
// button; the undo bar in Sheets.tsx takes it back. While dragging, the target status shows under the row: Sheets.tsx
// renders `.hs-under.up` / `.hs-under.down` inside the row's trail, parked just past the row's edges, so they slide in
// with the row (the list clips them with `overflow-x: clip`). At the end of the ladder there is no underlay and the row
// only rubber-bands. Native touch listeners on the list box (iOS fires `pointercancel` once it starts scrolling, so
// pointer events can't drag; see src/ui/CLAUDE.md). The row moves by an inline transform, so memoised rows never
// re-render for it. Rows are `#qm-<index>` (QmList), so `onSwipe` gets the index into the list Sheets passed.
import { useEffect, useRef } from 'react';
import type { WordStatus } from '../../lib/types';

export type SwipeDir = 'up' | 'down';

/** The status one step up or down the ladder, or null at its end. Not studied and Not known share the bottom rung. */
export function stepStatus(s: WordStatus, dir: SwipeDir): WordStatus | null {
  if (dir === 'up') return s === 'mastered' ? null : s === 'studying' ? 'mastered' : 'studying';
  return s === 'mastered' ? 'studying' : s === 'studying' ? 'notknown' : null;
}

export function useRowSwipe(el: HTMLElement | null, on: boolean, onSwipe: (index: number, dir: SwipeDir) => void): void {
  const cb = useRef(onSwipe);
  cb.current = onSwipe;
  useEffect(() => {
    if (!on || !el) return;
    let row: HTMLElement | null = null;
    let x0 = 0;
    let y0 = 0;
    let dx = 0;
    let width = 0;
    let mode: 'idle' | 'x' | 'y' = 'idle';
    let swallow = 0;

    const threshold = () => Math.max(80, width * 0.35);
    const under = (r: HTMLElement, dir: SwipeDir) => r.querySelector<HTMLElement>(`.hs-under.${dir}`);
    const place = (r: HTMLElement, x: number, animate: boolean) => {
      r.style.transition = animate ? 'transform 0.3s var(--ease)' : 'none';
      r.style.transform = x ? `translateX(${x}px)` : '';
      r.classList.toggle('swiped', x !== 0);
    };

    const start = (e: TouchEvent) => {
      row = null;
      if (e.touches.length !== 1) return;
      const target = e.target as Element;
      const r = target.closest<HTMLElement>('.ql-row');
      if (!r || target.closest('input, textarea')) return;
      row = r;
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
      dx = 0;
      width = r.offsetWidth;
      mode = 'idle';
    };
    const move = (e: TouchEvent) => {
      if (!row) return;
      const t = e.touches[0];
      const mx = t.clientX - x0;
      const my = t.clientY - y0;
      if (mode === 'idle') {
        if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.2) mode = 'x';
        else if (Math.abs(my) > 10) {
          mode = 'y';
          row = null;
          return;
        } else return;
      }
      e.preventDefault();
      const u = under(row, mx < 0 ? 'up' : 'down');
      // No step that way: rubber band only.
      dx = u ? Math.max(-width, Math.min(width, mx)) : mx / 4;
      place(row, dx, false);
      under(row, 'up')?.classList.toggle('armed', dx <= -threshold());
      under(row, 'down')?.classList.toggle('armed', dx >= threshold());
    };
    const end = () => {
      const r = row;
      row = null;
      if (!r || mode !== 'x') return;
      swallow = Date.now();
      const dir: SwipeDir = dx < 0 ? 'up' : 'down';
      const go = Math.abs(dx) >= threshold() && !!under(r, dir);
      r.querySelectorAll('.hs-under.armed').forEach((u) => u.classList.remove('armed'));
      place(r, 0, true);
      const i = Number(r.id.replace(/^qm-/, ''));
      if (go && Number.isFinite(i)) cb.current(i, dir);
    };
    // The tap that ends a swipe must not open the word or toggle a button.
    const click = (e: MouseEvent) => {
      if (Date.now() - swallow < 450) {
        e.stopPropagation();
        e.preventDefault();
      }
    };

    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end, { passive: true });
    el.addEventListener('touchcancel', end, { passive: true });
    el.addEventListener('click', click, true);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('click', click, true);
    };
  }, [el, on]);
}
