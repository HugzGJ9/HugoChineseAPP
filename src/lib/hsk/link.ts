// Links between HSK rows and Hugo's workbook words (plan 2026-12-02-hsk30-lists D6, WP2 step 2). A linked row shows and
// acts on the workbook note (his hanzi, pinyin, meaning, status; marks carry his id, so write-back works as before). A
// linked HSK id that differs from his id becomes an in-memory alias, so marks and reviews made on the HSK word while
// the switch was off follow the word. Pure: every device links the same way.
//
// Only workbook notes of kind `vocab` are candidates (his measure-word, synonym and grammar sheets stay apart). Each HSK
// row takes the first rule that matches:
// 1. Rename: the workbook renames (meta.aliases) lead from the row's base id to a current note.
// 2. Exact id (rows outside collision groups); a `reading` issue when the tones differ.
// 3. Collision group (the id has `~`), base id equal: every member whose numbered reading equals his links; when no
//    member matches, none links and the group gets one `unlinked-reading` issue.
// 4. Erhua only: the word has one syllabus row, and exactly one note has the same hanzi with its toneless reading
//    plus or minus a final r (`erhua` issue).
// 5. Alt form: the word has one syllabus row, and exactly one note lists it in `alts` (its alt reading, when given, has
//    the same toneless form).
// Otherwise: several candidates → `ambiguous`; the same hanzi under a reading no HSK row took → `unlinked-reading`.
// Several rows may link to one note (本1/本2).
import type { Note } from '../types';
import { resolveNoteId } from '../engine/schedule';
import type { HskBook, HskLinkIssue, HskRef } from './types';

/** The id without its collision suffix: 'v:只|zhi~3' → 'v:只|zhi'. */
export function hskBase(id: string): string {
  const i = id.indexOf('~');
  return i < 0 ? id : id.slice(0, i);
}

/** Toneless reading of a vocab id (`v:学习|xuexi` → `xuexi`). */
const tonelessOf = (id: string): string => hskBase(id).slice(id.indexOf('|') + 1);
/** A numbered reading without spaces ('xue2 xi2' and 'xue2xi2' are the same reading). */
const num = (q: string): string => q.replace(/\s+/g, '').toLowerCase();
/** Toneless form of a numbered reading ('yi4 dian3 r5' → 'yidianr'). */
const tonelessNum = (num: string): string => num.replace(/[0-9\s]/g, '').toLowerCase();

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}

/**
 * Link HSK rows (`notes` with their `refs`, aligned) to workbook notes. `renames` = the workbook's aliases (old id →
 * new id). Returns HSK id → workbook id, the aliases (linked HSK ids that differ from his id) and the issues.
 */
export function linkHsk(
  notes: Note[],
  refs: HskRef[],
  workbook: Note[],
  renames: Record<string, string> = {},
): Pick<HskBook, 'link' | 'aliases' | 'issues'> {
  const link = new Map<string, string>();
  const aliases: Record<string, string> = {};
  const issues: HskLinkIssue[] = [];
  const vocab = workbook.filter((n) => n.kind === 'vocab');
  if (!vocab.length || !notes.length) return { link, aliases, issues };

  const byId = new Map<string, Note>();
  const byHanzi = new Map<string, Note[]>();
  const byAlt = new Map<string, Note[]>();
  for (const n of vocab) {
    byId.set(n.id, n);
    push(byHanzi, n.hanzi, n);
    for (const a of new Set(n.alts)) if (a !== n.hanzi) push(byAlt, a, n);
  }
  const ids = new Set(byId.keys());
  const hasRenames = Object.keys(renames).length > 0;
  // Syllabus rows per word, and collision groups per base id.
  const rowsOfWord = new Map<string, number>();
  for (const n of notes) rowsOfWord.set(n.hanzi, (rowsOfWord.get(n.hanzi) ?? 0) + 1);
  const groups = new Map<string, number[]>();
  notes.forEach((n, i) => {
    if (n.id.includes('~')) push(groups, hskBase(n.id), i);
  });

  const add = (i: number, to: Note) => {
    const id = notes[i].id;
    link.set(id, to.id);
    if (id !== to.id) aliases[id] = to.id;
  };
  const issue = (i: number, kind: HskLinkIssue['kind'], yours?: Note, hsk = refs[i]?.p ?? notes[i].pinyin) => {
    issues.push({ n: refs[i]?.n ?? 0, hanzi: notes[i].hanzi, kind, ...(yours ? { yours: yours.pinyin } : {}), hsk });
  };
  /** Rule 1: the note the workbook renames lead to from this base id, if any. */
  const renamed = (base: string): Note | undefined => {
    if (!hasRenames || renames[base] == null) return undefined;
    const to = resolveNoteId(base, renames, ids);
    return to !== base ? byId.get(to) : undefined;
  };

  const readings = (members: number[]) => members.map((i) => refs[i]?.p ?? notes[i].pinyin).join(' / ');
  // Rows left unlinked by rules 1–5, and whether their candidates were several (rules 4–5).
  const unlinked: { i: number; ambiguous: boolean; group?: number[] }[] = [];

  // Collision groups (rules 1 and 3, by the tones): all members at once. A member never links by rules 4–5 (its word
  // has several syllabus rows).
  const done = new Set<number>();
  for (const [base, members] of groups) {
    for (const i of members) done.add(i);
    const target = renamed(base) ?? byId.get(base);
    const match = target ? members.filter((i) => num(notes[i].pinyinNum) === num(target.pinyinNum)) : [];
    if (target && !match.length) issue(members[0], 'unlinked-reading', target, readings(members));
    else if (!target) unlinked.push({ i: members[0], ambiguous: false, group: members });
    for (const i of match) add(i, target!);
  }

  notes.forEach((n, i) => {
    if (done.has(i)) return;
    // 1. Rename.
    const r = renamed(n.id);
    if (r) return add(i, r);
    // 2. Exact id.
    const exact = byId.get(n.id);
    if (exact) {
      add(i, exact);
      if (num(exact.pinyinNum) !== num(n.pinyinNum)) issue(i, 'reading', exact);
      return;
    }
    let ambiguous = false;
    // Most rows have no candidate at all: nothing to build for them (the lists are about 11,000 rows).
    const sameHanzi = byHanzi.get(n.hanzi);
    const alts = byAlt.get(n.hanzi);
    if (!sameHanzi && !alts) return;
    if (rowsOfWord.get(n.hanzi) === 1) {
      // 4. Erhua only.
      const tl = tonelessOf(n.id);
      const erhua = (sameHanzi ?? []).filter((x) => {
        const t = tonelessOf(x.id);
        return t === tl + 'r' || t + 'r' === tl;
      });
      if (erhua.length === 1) {
        add(i, erhua[0]);
        return issue(i, 'erhua', erhua[0]);
      }
      ambiguous = erhua.length > 1;
      // 5. Alt form.
      if (!ambiguous) {
        const alt = (alts ?? []).filter((x) => {
          const ap = x.altPinyin?.[x.alts.indexOf(n.hanzi)];
          return !ap || tonelessNum(ap) === tl;
        });
        if (alt.length === 1) return add(i, alt[0]);
        ambiguous = alt.length > 1;
      }
    }
    // A row without a candidate of the same hanzi and not ambiguous gets no issue below.
    if (ambiguous || sameHanzi) unlinked.push({ i, ambiguous });
  });

  // Issues of rows left alone: several candidates, or the same word in his list under a reading no HSK row took.
  const taken = new Set(link.values());
  for (const u of unlinked) {
    if (u.ambiguous) {
      issue(u.i, 'ambiguous');
      continue;
    }
    const free = (byHanzi.get(notes[u.i].hanzi) ?? []).filter((x) => !taken.has(x.id));
    if (free.length) issue(u.i, free.length > 1 ? 'ambiguous' : 'unlinked-reading', free.length === 1 ? free[0] : undefined, u.group ? readings(u.group) : undefined);
  }
  issues.sort((a, b) => a.n - b.n);
  return { link, aliases, issues };
}
