// Sheets v2: swipe a row left to show its actions (Status, Wrong), like iOS Mail. Native touch listeners on the list box
// (iOS fires `pointercancel` once it starts scrolling, so pointer events can't drag; see src/ui/CLAUDE.md). The row moves
// by an inline transform, so memoised rows never re-render for it. The actions sit at `left: 100%` inside the row and the
// list clips them (`overflow-x: clip`). One row open at a time; any other touch, tap or scroll closes it.
import { useEffect, type RefObject } from 'react';

const W = 148; // width of the two actions, matches .hs-swipe in sheets.css

export function useRowSwipe(box: RefObject<HTMLElement | null>, on: boolean): void {
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    let row: HTMLElement | null = null;
    let open: HTMLElement | null = null;
    let x0 = 0;
    let y0 = 0;
    let base = 0;
    let dx = 0;
    let mode: 'idle' | 'x' | 'y' = 'idle';
    let swallow = 0;

    const place = (r: HTMLElement, x: number, animate: boolean) => {
      r.style.transition = animate ? 'transform 0.32s var(--ease)' : 'none';
      r.style.transform = x ? `translateX(${x}px)` : '';
      r.classList.toggle('swiped', x !== 0);
    };
    const close = () => {
      if (!open) return;
      place(open, 0, true);
      open = null;
    };

    const start = (e: TouchEvent) => {
      row = null;
      if (e.touches.length !== 1) return;
      const target = e.target as Element;
      const r = target.closest<HTMLElement>('.ql-row');
      if (open && !(r === open && target.closest('.hs-swipe'))) {
        // A touch anywhere but on the open row's actions just closes it (iOS): the tap that follows is swallowed.
        close();
        swallow = Date.now();
        return;
      }
      if (!r || target.closest('input, .hs-swipe')) return;
      row = r;
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
      base = 0;
      dx = 0;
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
      const x = base + mx;
      // Rubber band past the actions' width.
      dx = x > 0 ? 0 : x < -W ? -W + (x + W) / 3 : x;
      place(row, dx, false);
    };
    const end = () => {
      if (!row || mode !== 'x') {
        row = null;
        return;
      }
      swallow = Date.now();
      if (dx < -W / 2) {
        place(row, -W, true);
        open = row;
      } else place(row, 0, true);
      row = null;
    };
    const click = (e: MouseEvent) => {
      if (Date.now() - swallow < 450) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      // An action was tapped: let it run, then slide the row back.
      if ((e.target as Element).closest('.hs-swipe')) setTimeout(close, 0);
    };
    const scroll = () => close();

    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end, { passive: true });
    el.addEventListener('touchcancel', end, { passive: true });
    el.addEventListener('click', click, true);
    window.addEventListener('scroll', scroll, { passive: true });
    return () => {
      close();
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('click', click, true);
      window.removeEventListener('scroll', scroll);
    };
  }, [box, on]);
}
