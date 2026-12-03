// HSK words next to workbook words (plan 2026-12-02-hsk30-lists D5–D8, D10, WP2 step 3). Pure functions over the
// store's state:
// - `state.notes`/`noteMap` keep meaning "the workbook list" (sync, import guard, PC copy, write-back, backups).
// - `state.words`/`wordMap` = workbook notes (switch on) plus the HSK words not linked to one: what screens and the
//   engine use (`composeWords`).
// - FSRS cards exist only for workbook notes and words with a review event or an engine mark (`studyNotes`, D8).
// - One status per word (`wordStatuses`, D7): workbook notes as before (the newer of his mark and the Excel colour),
//   other words their latest status mark, else Not studied. HSK rows never go through `colourStatus`: their tab keys
//   are `hsk:<level>` (':' is not allowed in an Excel sheet name), so they never clash with his sheets.
import type { Note, ReviewEvent, StatusMark, VocabFile, WordStatus } from '../types';
import { noteOfCard } from '../engine/schedule';
import { latestStatusMarks, markStatus, noteStatuses, sheetRows, type SheetRow } from '../status';
import { hskWords, levelLabel, type HskData } from './load';
import { linkHsk } from './link';
import { HSK_LEVELS, type HskBook, type HskLevel, type HskRef } from './types';

const TAB_PREFIX = 'hsk:';

/** Sheets tab key of a level: 'hsk:1' … 'hsk:7-9'. */
export const hskTab = (l: HskLevel): string => TAB_PREFIX + l;

/** Level of an HSK tab key, else null. */
export function tabLevel(key: string): HskLevel | null {
  if (!key.startsWith(TAB_PREFIX)) return null;
  const l = key.slice(TAB_PREFIX.length);
  return (HSK_LEVELS as readonly string[]).includes(l) ? (l as HskLevel) : null;
}

export function isHskTab(key: string): boolean {
  return tabLevel(key) != null;
}

/** 'HSK 1' … 'HSK 7–9' for HSK tabs, else the key itself (a workbook sheet name). */
export function tabLabel(key: string): string {
  const l = tabLevel(key);
  return l ? levelLabel(l) : key;
}

/** The HSK words linked to the workbook (`renames` = meta.aliases). Null without lists. */
export function buildBook(data: HskData | null, workbook: Note[], renames?: Record<string, string>): HskBook | null {
  if (!data) return null;
  const { notes, refs } = hskWords(data);
  const l = linkHsk(notes, refs, workbook, renames);
  const byNote = new Map<string, HskRef[]>();
  notes.forEach((n, i) => {
    const id = l.link.get(n.id) ?? n.id;
    const list = byNote.get(id);
    if (list) list.push(refs[i]);
    else byNote.set(id, [refs[i]]);
  });
  return { notes, refs, link: l.link, aliases: { ...(data.index.aliases ?? {}), ...l.aliases }, byNote, issues: l.issues };
}

/** Workbook notes first when the switch is on, then the HSK words not linked to one. */
export function composeWords(wb: boolean, workbook: Note[], book: HskBook | null): Note[] {
  const out = wb ? workbook.slice() : [];
  if (book) for (const n of book.notes) if (!book.link.has(n.id)) out.push(n);
  return out;
}

/** Marks that change cards (engine marks). Status marks (st:*) and the Wrong label do not bring a word into reviews. */
const ENGINE_MARKS = new Set(['known', 'relearn', 'suspend', 'unsuspend']);

/** Note ids with a review event or an engine mark (alias-resolved views). */
export function studiedIds(events: ReviewEvent[], marks: StatusMark[]): Set<string> {
  const out = new Set<string>();
  for (const e of events) out.add(noteOfCard(e.card));
  for (const m of marks) if (ENGINE_MARKS.has(m.a)) out.add(m.note);
  return out;
}

/** Words that get FSRS cards (D8): workbook notes, plus words with a review event or an engine mark. */
export function studyNotes(words: Note[], workbookIds: ReadonlySet<string>, events: ReviewEvent[], marks: StatusMark[]): Note[] {
  const touched = studiedIds(events, marks);
  if (!touched.size) return words.filter((n) => workbookIds.has(n.id));
  return words.filter((n) => workbookIds.has(n.id) || touched.has(n.id));
}

// ---------- statuses ----------

// The workbook's sheet rows of the last call (identity of notes, marks and colour times): shared by wordStatuses and
// bookRows, which run on every marks change.
let rowsMemo: { notes: Note[]; marks: StatusMark[]; since: VocabFile['colourSince']; rows: Map<string, SheetRow[]>; statuses: Map<string, WordStatus>; marked: Map<string, StatusMark> } | null = null;

function workbookRows(notes: Note[], marks: StatusMark[], since: VocabFile['colourSince']) {
  if (rowsMemo && rowsMemo.notes === notes && rowsMemo.marks === marks && rowsMemo.since === since) return rowsMemo;
  const rows = sheetRows(notes, marks, since);
  const marked = new Map<string, StatusMark>();
  for (const list of rows.values()) for (const r of list) if (r.mark) marked.set(r.note.id, r.mark);
  rowsMemo = { notes, marks, since, rows, statuses: noteStatuses(rows), marked };
  return rowsMemo;
}

let statusMemo: { workbook: Note[]; marks: StatusMark[]; since: VocabFile['colourSince']; words: Note[]; out: Map<string, WordStatus> } | null = null;

/**
 * One status per word (D7): workbook notes from their rows (`noteStatuses`), every other word from its latest status
 * mark, else Not studied. Memoised on the identity of its inputs.
 */
export function wordStatuses(workbook: Note[], marks: StatusMark[], since: VocabFile['colourSince'], words: Note[]): Map<string, WordStatus> {
  const m = statusMemo;
  if (m && m.workbook === workbook && m.marks === marks && m.since === since && m.words === words) return m.out;
  const out = new Map(workbookRows(workbook, marks, since).statuses);
  const latest = latestStatusMarks(marks);
  for (const n of words) {
    if (out.has(n.id)) continue;
    const mk = latest.get(n.id);
    out.set(n.id, (mk && markStatus(mk.a)) || 'new');
  }
  statusMemo = { workbook, marks, since, words, out };
  return out;
}

// ---------- Sheets rows ----------

const HIDDEN_SHEETS = /^exam$/i;

/** The parts of an HSK row that don't depend on statuses (a row of an earlier call). */
type HskSlot = Pick<SheetRow, 'key' | 'note' | 'ref' | 'hsk'>;

/**
 * The HSK rows of the last call, kept so a marks change only maps statuses (plan "Size and speed budget"): the slots per
 * tab depend on the book and the words only; a row whose status and mark did not change is the same object as before,
 * and a tab without a changed row is the same array.
 */
let hskMemo: { book: HskBook; wordMap: Map<string, Note>; slots: Map<string, HskSlot[]>; marks: StatusMark[]; wbRows: ReturnType<typeof workbookRows>; rows: Map<string, SheetRow[]> } | null = null;

function hskRows(book: HskBook, wordMap: Map<string, Note>, marks: StatusMark[], wbRows: ReturnType<typeof workbookRows>): Map<string, SheetRow[]> {
  const m = hskMemo;
  const same = !!m && m.book === book && m.wordMap === wordMap;
  if (same && m.marks === marks && m.wbRows === wbRows) return m.rows;
  let latest: Map<string, StatusMark> | null = null;
  const statusOf = (id: string): [WordStatus, StatusMark | undefined] => {
    const st = wbRows.statuses.get(id);
    if (st) return [st, wbRows.marked.get(id)];
    latest ??= latestStatusMarks(marks);
    const mk = latest.get(id);
    const ms = mk ? markStatus(mk.a) : null;
    return ms ? [ms, mk] : ['new', undefined];
  };
  const row = (s: HskSlot, status: WordStatus, mark: StatusMark | undefined): SheetRow => ({
    key: s.key,
    note: s.note,
    ref: s.ref,
    excel: 'new',
    since: 0,
    status,
    ...(mark ? { mark } : {}),
    hsk: s.hsk,
  });
  const out = new Map<string, SheetRow[]>();
  if (!same) {
    // New lists or words: the rows are built once; they are the slots of later calls.
    for (const l of HSK_LEVELS) out.set(hskTab(l), []);
    for (let i = 0; i < book.notes.length; i++) {
      const own = book.notes[i];
      const ref = book.refs[i];
      const linked = book.link.get(own.id);
      const note = (linked != null ? wordMap.get(linked) : undefined) ?? wordMap.get(own.id) ?? own;
      const sheet = hskTab(ref.level);
      const [status, mark] = statusOf(note.id);
      out.get(sheet)!.push(row({ key: `hsk#${ref.n}`, note, ref: { sheet, row: ref.k, id: String(ref.k) }, hsk: ref }, status, mark));
    }
    hskMemo = { book, wordMap, slots: out, marks, wbRows, rows: out };
    return out;
  }
  // Same words, other marks: only the statuses are mapped.
  for (const [sheet, list] of m.slots) {
    const prev = m.rows.get(sheet)!;
    const rows: SheetRow[] = new Array(list.length);
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const [status, mark] = statusOf(list[i].note.id);
      const p = prev[i];
      // Marks never change once made (ids are never reused): the same id on the same note is the same mark.
      if (p.status === status && p.mark?.id === mark?.id && p.mark?.note === mark?.note) rows[i] = p;
      else {
        rows[i] = row(list[i], status, mark);
        changed = true;
      }
    }
    out.set(sheet, changed ? rows : prev);
  }
  hskMemo = { book, wordMap, slots: m.slots, marks, wbRows, rows: out };
  return out;
}

// The result of the last call (Sheets and Cards ask with the same state).
let bookMemo: { args: unknown[]; out: Map<string, SheetRow[]> } | null = null;

/**
 * Sheets tabs and their rows: the HSK tabs in level order (every level once the lists exist, empty while a level is
 * still loading), then, with the switch on, his sheets in workbook order (meta.report, then the rest), without a sheet
 * named "Exam". An HSK row shows the note it is linked to (his word) or the HSK word, with the word's one status.
 * Memoised on the identity of its inputs; after a marks change, the HSK rows whose status did not change are reused.
 */
export function bookRows(o: {
  book: HskBook | null;
  wb: boolean;
  notes: Note[];
  marks: StatusMark[];
  meta: Pick<VocabFile, 'colourSince' | 'report'> | null;
  wordMap: Map<string, Note>;
}): Map<string, SheetRow[]> {
  const { book, wb, marks, meta, wordMap } = o;
  const args = [book, wb, o.notes, marks, meta, wordMap];
  if (bookMemo && bookMemo.args.every((a, i) => a === args[i])) return bookMemo.out;
  const notes = wb ? o.notes : [];
  const wbRows = workbookRows(notes, marks, meta?.colourSince);
  const out = book ? new Map(hskRows(book, wordMap, marks, wbRows)) : new Map<string, SheetRow[]>();
  if (wb) {
    const names = (meta?.report?.map((r) => r.name) ?? []).filter((n) => wbRows.rows.has(n));
    for (const n of wbRows.rows.keys()) if (!names.includes(n)) names.push(n);
    for (const n of names) if (!HIDDEN_SHEETS.test(n) && !out.has(n)) out.set(n, wbRows.rows.get(n)!);
  }
  bookMemo = { args, out };
  return out;
}
