import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Note } from '../lib/types';
import { toneClasses } from '../lib/pinyin';
import { meaning, setLang, useApp, type Lang } from '../lib/store';
import { speak } from '../lib/speech';
import {
  BookOpen, BookText, CalendarDays, ChartColumn, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, CircleCheck, CircleDashed,
  CircleDot, CircleX, Clock, Cloud, Crown, Download, Ellipsis, ExternalLink, Eye, FileText, Folder, Globe, Info, KeyRound, Layers, List,
  ListChecks, ListFilter, Lock, LogOut, Mail, PenLine, Plus, RefreshCw, Search, Settings, ShieldCheck, Shuffle, Smartphone, Sparkles, SquareDashed, Table2, Trash2,
  Undo2, Upload, User, Users, Volume2, Wifi, X, Zap, type LucideIcon,
} from 'lucide-react';

// One outline icon set: Lucide, tree-shaken (named imports only). Names are the app's own; `filled` (the selected tab)
// has no filled glyph in Lucide, so it draws the same icon with a heavier stroke. Size comes from CSS (`--icon`).
const paths: Record<string, LucideIcon> = {
  sheets: Table2,
  today: CalendarDays,
  quick: Eye,
  eye: Eye,
  words: BookText,
  grammar: ListChecks,
  stats: ChartColumn,
  settings: Settings,
  sound: Volume2,
  close: X,
  back: ChevronLeft,
  chevron: ChevronRight,
  'chevron-down': ChevronDown,
  updown: ChevronsUpDown,
  undo: Undo2,
  sync: RefreshCw,
  pen: PenLine,
  shuffle: Shuffle,
  check: Check,
  more: Ellipsis,
  search: Search,
  filter: ListFilter,
  plus: Plus,
  trash: Trash2,
  upload: Upload,
  download: Download,
  folder: Folder,
  cloud: Cloud,
  key: KeyRound,
  globe: Globe,
  info: Info,
  sparkles: Sparkles,
  book: BookOpen,
  clock: Clock,
  lock: Lock,
  doc: FileText,
  external: ExternalLink,
  list: List,
  'check-circle': CircleCheck,
  'x-circle': CircleX,
  crown: Crown,
  bolt: Zap,
  device: Smartphone,
  wifi: Wifi,
  outline: SquareDashed,
  cards: Layers,
  user: User,
  users: Users,
  mail: Mail,
  shield: ShieldCheck,
  'log-out': LogOut,
  'st-new': CircleDashed,
  'st-studying': CircleDot,
  'st-notknown': CircleX,
  'st-mastered': CircleCheck,
};

export type IconName = keyof typeof paths;

export function Icon({ name, title, filled = false, className }: { name: IconName | string; title?: string; filled?: boolean; className?: string }) {
  const Glyph = paths[name];
  if (!Glyph) return null;
  return (
    <Glyph
      className={className ? `icon ${className}` : 'icon'}
      strokeWidth={filled ? 2.25 : 1.75}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
    </Glyph>
  );
}

export function Pinyin({ text, className = '' }: { text: string; className?: string }) {
  if (!text) return null;
  return (
    <span className={`pinyin ${className}`}>
      {toneClasses(text).map((p, i) => (
        <span key={i} className={p.tone ? `t${p.tone}` : undefined}>
          {p.text}
        </span>
      ))}
    </span>
  );
}

/** A word written in practice-grid squares, one per character. */
export function GridWord({ text, cell, onClick, label }: { text: string; cell?: number; onClick?: () => void; label?: string }) {
  const chars = [...text];
  const style = cell ? ({ '--cell': `${cell}px` } as React.CSSProperties) : undefined;
  const size = chars.length > 4 ? 'gw-s' : chars.length > 2 ? 'gw-m' : 'big';
  const auto = !cell ? (size === 'gw-s' ? 56 : size === 'gw-m' ? 84 : undefined) : undefined;
  const st = auto ? ({ '--cell': `${auto}px` } as React.CSSProperties) : style;
  const inner = chars.map((c, i) => (
    <span key={i} className="grid-cell" aria-hidden="true">
      {c}
    </span>
  ));
  return onClick ? (
    <button type="button" className={`grid-word ${size}`} style={{ ...st, border: 0, padding: 0, background: 'none' }} onClick={onClick} aria-label={label ?? `${text}, play audio`}>
      {inner}
    </button>
  ) : (
    <span className={`grid-word ${size}`} style={st} role="img" aria-label={label ?? text}>
      {inner}
    </span>
  );
}

export function Meaning({ note, lang, className = '' }: { note: Note; lang?: Lang; className?: string }) {
  const current = useApp((s) => s.lang);
  const m = meaning(note, lang ?? current);
  return (
    <span className={className}>
      {m.text}{' '}
      {m.source === 'auto' && <span className="tag auto" title="French from CFDICT (chine.in)">auto</span>}
      {m.source === 'en' && (lang ?? current) === 'fr' && <span className="tag" title="No French meaning yet">EN</span>}
    </span>
  );
}

export function LangSwitch() {
  const lang = useApp((s) => s.lang);
  return (
    <Segmented
      label="Meaning language"
      value={lang}
      onChange={setLang}
      options={[
        { value: 'en', label: 'EN' },
        { value: 'fr', label: 'FR' },
      ]}
    />
  );
}

/** iOS segmented control. Buttons keep aria-pressed so screens and tests that read it still work. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  className = '',
}: {
  options: { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={`seg ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** iOS switch: a checkbox with role="switch". Put it inside a <label> (see SwitchRow) or give it a label. */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />;
}

export function AudioButton({ text, label = 'Play audio' }: { text: string; label?: string }) {
  return (
    <button type="button" className="icon-btn" onClick={() => speak(text)} aria-label={label} title={`${label} (A)`}>
      <Icon name="sound" />
    </button>
  );
}

let toastSet: ((m: string | null) => void) | null = null;
export function toast(m: string) {
  toastSet?.(m);
}
export function Toaster() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    toastSet = setMsg;
    return () => {
      toastSet = null;
    };
  }, []);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 2400);
    return () => clearTimeout(t);
  }, [msg]);
  return msg ? (
    <div className="toast" role="status">
      {msg}
    </div>
  ) : null;
}

const BACK_LABEL: Record<string, string> = { '#/settings': 'Settings', '#/settings/advanced': 'Advanced', '#/today': 'Today', '#/sheets': 'Sheets', '#/quick': 'Quick', '#/words': 'Words' };

/**
 * iOS navigation bar with a large title. The large title scrolls with the page; once it passes under the bar,
 * the bar turns translucent and shows the inline title. `children` are trailing actions (keep them compact).
 */
export function TopBar({ title, children, back, backLabel }: { title: ReactNode; children?: ReactNode; back?: string; backLabel?: string }) {
  const bar = useRef<HTMLDivElement>(null);
  const big = useRef<HTMLHeadingElement>(null);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let raf = 0;
    const check = () => {
      raf = 0;
      const b = bar.current?.getBoundingClientRect();
      const t = big.current?.getBoundingClientRect();
      if (b && t) setScrolled(t.bottom - 8 <= b.bottom);
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    check();
    window.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => {
      window.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
  const bare = !back && !children;
  const label = backLabel ?? (back ? BACK_LABEL[back] : undefined) ?? 'Back';
  return (
    <header className={`topbar lt${bare ? ' bare' : ''}`}>
      <div ref={bar} className={`navbar${scrolled ? ' on' : ''}`}>
        <div className="nb-lead">
          {back && (
            <a className="nb-back" href={back} aria-label={label === 'Back' ? 'Back' : `Back to ${label}`}>
              <Icon name="back" />
              <span>{label}</span>
            </a>
          )}
        </div>
        <div className="nb-title" aria-hidden="true">
          {title}
        </div>
        <div className="nb-trail">{children}</div>
      </div>
      <h1 ref={big} className="large-title">
        {title}
      </h1>
    </header>
  );
}

/** Inset grouped section: small header above, rounded card, optional footer below. */
export function Section({ title, footer, children, id, className = '' }: { title?: ReactNode; footer?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  const hid = id ? `${id}-h` : undefined;
  return (
    <section className={`group ${className}`} id={id} aria-labelledby={title && hid ? hid : undefined}>
      {title && (
        <h2 className="group-h" id={hid}>
          {title}
        </h2>
      )}
      <div className="group-card">{children}</div>
      {footer && <div className="group-f">{footer}</div>}
    </section>
  );
}

type RowProps = {
  label: ReactNode;
  /** Second line under the label, smaller and grey. */
  detail?: ReactNode;
  /** Grey value on the trailing side (iOS "value1" style). */
  value?: ReactNode;
  /** Leading icon in a coloured rounded square (Settings style). */
  icon?: string;
  iconBg?: string;
  /** Leading icon tinted, no badge. */
  glyph?: string;
  trailing?: ReactNode;
  href?: string;
  external?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  chevron?: boolean;
  tone?: 'action' | 'destructive';
  center?: boolean;
  className?: string;
};

/** One row of an inset list: a link, a button, or static content. */
export function Row({ label, detail, value, icon, iconBg, glyph, trailing, href, external, onClick, disabled, chevron, tone, center, className = '' }: RowProps) {
  const tap = !!(href || onClick);
  const cls = ['cell', tap && 'tap', (icon || glyph) && 'has-icon', tone, center && 'center', className].filter(Boolean).join(' ');
  const inner = (
    <>
      {icon && (
        <span className="cell-badge" style={{ background: iconBg ?? 'var(--gray)' }} aria-hidden="true">
          <Icon name={icon} />
        </span>
      )}
      {glyph && <Icon name={glyph} className="cell-glyph" />}
      <span className="cell-body">
        <span className="cell-label">{label}</span>
        {detail && <span className="cell-detail">{detail}</span>}
      </span>
      {value != null && <span className="cell-value">{value}</span>}
      {trailing}
      {(chevron ?? (!!href && !external)) && <Icon name="chevron" className="cell-chev" />}
      {external && <Icon name="external" className="cell-chev" />}
    </>
  );
  if (href)
    return (
      <a className={cls} href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
        {inner}
      </a>
    );
  if (onClick)
    return (
      <button type="button" className={cls} onClick={onClick} disabled={disabled}>
        {inner}
      </button>
    );
  return <div className={cls}>{inner}</div>;
}

/** A row with a trailing iOS switch; the whole row toggles it. */
export function SwitchRow({ label, detail, checked, onChange, disabled }: { label: ReactNode; detail?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="cell">
      <span className="cell-body">
        <span className="cell-label">{label}</span>
        {detail && <span className="cell-detail">{detail}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} />
    </label>
  );
}

/** Free content inside a group card (forms, notices, button rows), with the row padding and separators. */
export function Cell({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`cell cell-pad ${className}`}>{children}</div>;
}

export function StatusPill({ status }: { status: string }) {
  const label = status[0].toUpperCase() + status.slice(1);
  return <span className={`status s-${status}`}>{label}</span>;
}

export function formatAgo(t: number | undefined, now = Date.now()): string {
  if (!t) return 'never';
  const m = Math.round((now - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function formatDate(t: number): string {
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: new Date(t).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
}

export function useNow(intervalMs = 60000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    const vis = () => document.visibilityState === 'visible' && setNow(Date.now());
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [intervalMs]);
  return now;
}
