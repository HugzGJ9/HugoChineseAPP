// HSK words next to workbook words (plan 2026-12-02-hsk30-lists D5–D8, D10, WP2 step 3).
import { describe, expect, it } from 'vitest';
import type { Note, ReviewEvent, StatusMark, VocabFile } from '../types';
import { resolveMarkNotes } from '../engine/schedule';
import { copyFills, sheetRows } from '../status';
import { allRows } from '../quick';
import { bookRows, buildBook, composeWords, hskTab, isHskTab, studyNotes, tabLabel, wordStatuses } from './book';
import { hskFixture } from './fixture';

function wb(hanzi: string, num: string, sheet: string, row: number, over: Partial<Note> = {}): Note {
  return {
    id: `v:${hanzi}|${num.replace(/[0-9\s]/g, '')}`,
    kind: 'vocab',
    hanzi,
    alts: [],
    pinyin: num,
    pinyinNum: num,
    en: 'm',
    notes: [],
    tags: [],
    refs: [{ sheet, row }],
    order: row,
    studied: false,
    examples: [],
    ...over,
  };
}

const T = Date.UTC(2026, 11, 1);
let seq = 0;
const mark = (note: string, a: StatusMark['a'], t = T): StatusMark => ({ id: `m${++seq}`, note, a, t, dev: 'd1' });

/** A workbook: 只 zhǐ (links 只~3), 本 (links both 本), 爱 green on a general sheet, 学习 on HSK四级, and an Exam sheet. */
function workbook(): { notes: Note[]; meta: Pick<VocabFile, 'colourSince' | 'report'> } {
  const notes = [
    wb('只', 'zhi3', 'Vocab', 2),
    wb('本', 'ben3', 'Vocab', 3),
    wb('爱', 'ai4', 'Vocab', 4, { refs: [{ sheet: 'Vocab', row: 4, colour: 'A9D18E' }] }),
    wb('学习', 'xue2 xi2', 'HSK四级', 2, { order: 100002 }),
    wb('考试', 'kao3shi4', 'Exam', 2, { order: 200002 }),
  ];
  const report = ['HSK四级', 'Vocab', 'Exam'].map((name) => ({ name, kind: 'vocab' as const, rows: 1, notes: 1, studied: 0, colours: {} }));
  return { notes, meta: { report } };
}

function setup(on = true, marks: StatusMark[] = []) {
  const { notes, meta } = workbook();
  const book = buildBook(hskFixture(), on ? notes : [], {})!;
  const words = composeWords(on, notes, book);
  const wordMap = new Map(words.map((n) => [n.id, n]));
  const view = resolveMarkNotes(marks, book.aliases, new Set(words.map((n) => n.id)));
  const rows = bookRows({ book, wb: on, notes, marks: view, meta, wordMap });
  return { notes, meta, book, words, wordMap, view, rows };
}

describe('tabs', () => {
  it('keys and labels', () => {
    expect(hskTab('7-9')).toBe('hsk:7-9');
    expect(isHskTab('hsk:4')).toBe(true);
    expect(isHskTab('hsk:10')).toBe(false);
    expect(isHskTab('HSK四级')).toBe(false);
    expect(tabLabel('hsk:1')).toBe('HSK 1');
    expect(tabLabel('hsk:7-9')).toBe('HSK 7–9');
    expect(tabLabel('HSK四级')).toBe('HSK四级');
  });

  it('switch on: HSK tabs in level order, then his sheets in workbook order without Exam', () => {
    expect([...setup(true).rows.keys()]).toEqual(['hsk:1', 'hsk:2', 'hsk:3', 'hsk:4', 'hsk:5', 'hsk:6', 'hsk:7-9', 'HSK四级', 'Vocab']);
  });

  it('switch off: HSK tabs only', () => {
    const { rows } = setup(false);
    expect([...rows.keys()]).toEqual(['hsk:1', 'hsk:2', 'hsk:3', 'hsk:4', 'hsk:5', 'hsk:6', 'hsk:7-9']);
    expect([...rows.values()].flat()).toHaveLength(12);
  });

  it('no lists: his sheets only', () => {
    const { notes, meta } = workbook();
    const rows = bookRows({ book: null, wb: true, notes, marks: [], meta, wordMap: new Map(notes.map((n) => [n.id, n])) });
    expect([...rows.keys()]).toEqual(['HSK四级', 'Vocab']);
  });

  it('every level has a tab while one is still loading', () => {
    const d = hskFixture();
    const book = buildBook({ index: d.index, levels: d.levels.slice(0, 6) }, [], {})!;
    const rows = bookRows({ book, wb: false, notes: [], marks: [], meta: null, wordMap: new Map(book.notes.map((n) => [n.id, n])) });
    expect(rows.get('hsk:7-9')).toEqual([]);
    expect(rows.get('hsk:1')).toHaveLength(6);
  });
});

describe('rows', () => {
  it('row keys are unique; HSK rows carry their level position and ref', () => {
    const { rows } = setup(true);
    const keys = [...rows.values()].flat().map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    const hsk3 = rows.get('hsk:3')![0];
    expect(hsk3).toMatchObject({ key: 'hsk#8', ref: { sheet: 'hsk:3', row: 1, id: '1' }, excel: 'new', since: 0 });
    expect(hsk3.hsk).toMatchObject({ level: '3', n: 8, k: 1, p: 'zhǐ' });
  });

  it('a linked HSK row shows his note', () => {
    const { rows, notes } = setup(true);
    const zhi3 = rows.get('hsk:3')![0];
    expect(zhi3.note).toBe(notes[0]);
    const ben = rows.get('hsk:1')!.filter((r) => r.note.hanzi === '本');
    expect(ben.map((r) => r.note)).toEqual([notes[1], notes[1]]);
    // 只 zhī stays an HSK word.
    expect(rows.get('hsk:1')!.find((r) => r.key === 'hsk#4')!.note.id).toBe('v:只|zhi~1');
  });

  it('a green row of his gives Mastered on the linked HSK row', () => {
    const { rows } = setup(true);
    expect(rows.get('hsk:1')!.find((r) => r.note.hanzi === '爱')!.status).toBe('mastered');
    // HSK四级 starts Mastered: so does its word in HSK 2.
    expect(rows.get('hsk:2')![0].status).toBe('mastered');
  });

  it('an hsk:4 row is never Mastered by default', () => {
    const { rows } = setup(false);
    expect(rows.get('hsk:4')![0]).toMatchObject({ status: 'new', excel: 'new' });
    expect(setup(true).rows.get('hsk:4')![0].status).toBe('new');
  });

  it('a status mark on an HSK-only word gives its status, and names the mark', () => {
    const m = mark('v:只|zhi~1', 'st:studying');
    const { rows } = setup(true, [m]);
    const r = rows.get('hsk:1')!.find((x) => x.key === 'hsk#4')!;
    expect(r.status).toBe('studying');
    expect(r.mark).toBe(m);
    expect(rows.get('hsk:1')!.find((x) => x.key === 'hsk#1')!.mark).toBeUndefined();
  });

  it('a mark on a suffixed id shows on his linked note, and reaches his workbook row', () => {
    const m = mark('v:只|zhi~3', 'st:notknown');
    const { rows, view, notes, words } = setup(true, [m]);
    expect(view[0].note).toBe('v:只|zhi');
    expect(rows.get('hsk:3')![0]).toMatchObject({ status: 'notknown' });
    expect(rows.get('Vocab')!.find((r) => r.note.hanzi === '只')!.status).toBe('notknown');
    expect(wordStatuses(notes, view, undefined, words).get('v:只|zhi')).toBe('notknown');
    const fills = copyFills(sheetRows(notes, view, undefined));
    expect(fills).toEqual([expect.objectContaining({ sheet: 'Vocab', row: 2, fill: 'FFFF00' })]);
  });

  it('All lists each word once, at its first row', () => {
    const { rows, words } = setup(true);
    const all = allRows(rows);
    const ids = all.map((r) => r.note.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Every word but 考试 (only on the hidden Exam sheet).
    expect(ids.length).toBe(words.length - 1);
    expect(all.find((r) => r.note.hanzi === '学习')!.ref.sheet).toBe('hsk:2');
  });
});

describe('rows after a marks change (only statuses are mapped)', () => {
  it('same inputs: the same Map; new marks: unchanged rows and tabs are reused, the result equals a fresh build', () => {
    const { book, notes, meta, wordMap, rows, view } = setup(true);
    const args = { book, wb: true, notes, meta, wordMap };
    expect(bookRows({ ...args, marks: view })).toBe(rows);
    // A status on an HSK 5 word (谁) and on his linked word 只 (HSK 3 row and his Vocab row).
    const marks = [mark('v:谁|shei', 'st:studying', T + 1), mark('v:只|zhi', 'st:notknown', T + 2)];
    const next = bookRows({ ...args, marks });
    // A fresh build (other word map identity, so nothing is reused) gives the same rows.
    expect(next).toEqual(bookRows({ ...args, marks, wordMap: new Map(wordMap) }));
    expect(next.get('hsk:5')![0]).toMatchObject({ status: 'studying', mark: marks[0] });
    expect(next.get('hsk:3')![0]).toMatchObject({ status: 'notknown', note: notes[0] });
    expect(next.get('Vocab')!.find((r) => r.note === notes[0])!.status).toBe('notknown');
    // Tabs without a change are the same arrays; in a changed tab, the other rows are the same objects.
    for (const t of ['hsk:1', 'hsk:2', 'hsk:4', 'hsk:6', 'hsk:7-9']) expect(next.get(t)).toBe(rows.get(t));
    expect(next.get('hsk:5')).not.toBe(rows.get('hsk:5'));
  });

  it('a mark that does not change the status (an older one) keeps the rows; a newer one replaces only that row', () => {
    const d = hskFixture();
    const book = buildBook(d, [], {})!;
    const wordMap = new Map(book.notes.map((n) => [n.id, n]));
    const args = { book, wb: false, notes: [] as Note[], meta: null, wordMap };
    const m1 = mark('v:爱|ai', 'st:mastered', T + 10);
    const a = bookRows({ ...args, marks: [m1] });
    const b = bookRows({ ...args, marks: [m1, mark('v:爱|ai', 'st:studying', T + 5)] });
    expect(b.get('hsk:1')).toBe(a.get('hsk:1'));
    const m3 = mark('v:爱|ai', 'st:studying', T + 20);
    const c = bookRows({ ...args, marks: [m1, m3] });
    expect(c.get('hsk:1')![0]).toMatchObject({ status: 'studying', mark: m3 });
    expect(c.get('hsk:1')!.slice(1)).toEqual(a.get('hsk:1')!.slice(1));
    c.get('hsk:1')!.slice(1).forEach((r, i) => expect(r).toBe(a.get('hsk:1')![i + 1]));
    // The status goes back to new when the mark is gone.
    expect(bookRows({ ...args, marks: [] }).get('hsk:1')![0]).toMatchObject({ status: 'new' });
    expect(bookRows({ ...args, marks: [] }).get('hsk:1')![0].mark).toBeUndefined();
  });
});

describe('words', () => {
  it('composeWords: workbook notes first when on, then unlinked HSK words', () => {
    const { notes, book, words } = setup(true);
    expect(words.slice(0, notes.length)).toEqual(notes);
    // 12 HSK words, 5 of them linked (只~3, 本×2, 爱, 学习).
    expect(words.length).toBe(notes.length + 7);
    expect(composeWords(false, notes, book)).toHaveLength(12 - 5);
    expect(composeWords(true, notes, null)).toEqual(notes);
  });

  it('studyNotes: workbook notes, plus words with a review or an engine mark (not status marks)', () => {
    const { notes, words } = setup(true);
    const ids = new Set(notes.map((n) => n.id));
    expect(studyNotes(words, ids, [], [])).toEqual(notes);
    const ev: ReviewEvent = { id: 'e1', card: 'v:只|zhi~1#recog', r: 3, t: T, d: 1000, m: 'reveal', dev: 'd1' };
    const got = studyNotes(words, ids, [ev], [mark('v:谁|shei', 'suspend'), mark('v:爱戴|aidai', 'st:mastered'), mark('v:熟悉|shuxi', 'flag:wrong')]);
    expect(got.map((n) => n.id)).toEqual([...notes.map((n) => n.id), 'v:只|zhi~1', 'v:谁|shei']);
  });

  it('wordStatuses: his rows for his notes, the latest mark else Not studied for the others; memoised', () => {
    const { notes, words } = setup(true);
    const marks = [mark('v:谁|shei', 'st:mastered', T), mark('v:谁|shei', 'st:studying', T + 1)];
    const st = wordStatuses(notes, marks, undefined, words);
    expect(st.get('v:谁|shei')).toBe('studying');
    expect(st.get('v:爱戴|aidai')).toBe('new');
    expect(st.get('v:爱|ai')).toBe('mastered');
    expect(st.size).toBe(words.length);
    expect(wordStatuses(notes, marks, undefined, words)).toBe(st);
    expect(wordStatuses(notes, [...marks], undefined, words)).not.toBe(st);
  });
});

describe('posLabel', () => {
  it('names parts of speech in English or French, keeps brackets and unknown parts', async () => {
    const { posLabel } = await import('./pos');
    expect(posLabel('动、（名）', 'en')).toBe('verb, (noun)');
    expect(posLabel('动、（名）', 'fr')).toBe('verbe, (nom)');
    expect(posLabel('名、（动、量）', 'en')).toBe('noun, (verb, measure word)');
    expect(posLabel('数量', 'en')).toBe('numeral + measure word');
    expect(posLabel('后缀', 'fr')).toBe('suffixe');
    expect(posLabel('新词', 'en')).toBe('新词');
  });
});
