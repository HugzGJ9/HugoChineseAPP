// The four word statuses: a one-tap picker (segmented, coloured by status), the row chip and the status glyph.
import type { WordStatus } from '../lib/types';
import { STATUS_LABEL, WORD_STATUSES } from '../lib/status';
import { motionOn } from './motion';
import { Icon } from './common';
import './status.css';

const iOS = (): boolean =>
  typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/**
 * Ref for a button that should give a light haptic tick on iPhone (real taps only). Probe behind "Try new animations"
 * (plan 2026-11-22-ui-polish WP0); does nothing on other devices. Same trick as ios-haptics 3.3 (MIT): an invisible
 * label over the button toggles a hidden iOS `switch` checkbox, which ticks. Unlike the library it never reads
 * getComputedStyle: the buttons are `position: relative` in CSS. That read, once per status chip while a list mounts,
 * forced 400 style recalculations in a row: a 3 s freeze on every Sheets list on the iPhone (plan 2026-11-26 R10).
 */
const haptic = (el: HTMLElement | null) => {
  if (!el || !motionOn() || !iOS() || el.querySelector(':scope > [data-haptic-trigger]')) return;
  const label = document.createElement('label');
  label.setAttribute('data-haptic-trigger', '');
  label.setAttribute('aria-hidden', 'true');
  label.style.cssText = 'position:absolute;inset:0;touch-action:manipulation;-webkit-tap-highlight-color:transparent';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.style.cssText = 'position:absolute;width:1px;height:1px;margin:0;visibility:hidden';
  input.addEventListener('click', (e) => e.stopPropagation());
  label.append(input);
  el.append(label);
};

/** Status symbol (Lucide through Icon): dashed circle, dotted circle, cross in a circle, check in a circle. */
export function StatusIcon({ status, className = '' }: { status: WordStatus; className?: string }) {
  return <Icon name={`st-${status}`} className={`st-icon ${className}`.trim()} />;
}

export function StatusPicker({ value, onChange, compact = false }: { value: WordStatus; onChange: (s: WordStatus) => void; compact?: boolean }) {
  return (
    <div className={`st-seg ${compact ? 'compact' : ''}`} role="radiogroup" aria-label="Status">
      {WORD_STATUSES.map((s) => (
        <button key={s} ref={haptic} type="button" role="radio" aria-checked={value === s} className={`st-${s}`} onClick={() => onChange(s)}>
          <StatusIcon status={s} />
          <span>{STATUS_LABEL[s]}</span>
        </button>
      ))}
    </div>
  );
}

/** The status of one row: a 44px button holding a tinted capsule (icon, and the label when there is room). */
export function StatusChip({ status, onClick }: { status: WordStatus; onClick: () => void }) {
  return (
    <button ref={haptic} type="button" className="status-chip" onClick={onClick} aria-label={`Status: ${STATUS_LABEL[status]}`} aria-haspopup="menu">
      <span className={`sc-pill st-${status}`}>
        <StatusIcon status={status} />
        <span className="sc-label">{STATUS_LABEL[status]}</span>
      </span>
    </button>
  );
}
