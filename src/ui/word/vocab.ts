// The word list as the word sheet sees it: the longest-match index, each word's status and a lookup by id. It covers every
// word the app shows (his workbook plus the HSK lists, `words`), so a tapped sentence word finds an HSK word too. One
// computation is shared by every line on screen (module memo, keyed on the store arrays) (plan 2026-11-23 D4).
import type { Note, WordStatus } from '../../lib/types';
import { useApp } from '../../lib/store';
import { wordStatuses } from '../../lib/hsk/book';
import { vocabIndex, type VocabIndex } from '../../lib/sentence';

export interface Vocab { index: VocabIndex; statuses: Map<string, WordStatus>; byId: Map<string, Note> }

// The index and the lookup depend on the words only; statuses also on marks and Excel colour times.
let base: { words: unknown; index: VocabIndex; byId: Map<string, Note> } | null = null;
let memo: { notes: unknown; words: unknown; marks: unknown; meta: unknown; out: Vocab } | null = null;

export function useVocab(): Vocab {
  const notes = useApp((s) => s.notes);
  const words = useApp((s) => s.words);
  const marks = useApp((s) => s.marks);
  const meta = useApp((s) => s.meta);
  if (!memo || memo.notes !== notes || memo.words !== words || memo.marks !== marks || memo.meta !== meta) {
    if (!base || base.words !== words) base = { words, index: vocabIndex(words), byId: new Map(words.map((n) => [n.id, n])) };
    memo = { notes, words, marks, meta, out: { index: base.index, byId: base.byId, statuses: wordStatuses(notes, marks, meta?.colourSince, words) } };
  }
  return memo.out;
}
