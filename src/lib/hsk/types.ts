// HSK 3.0 lists (plan .claude/plans/2026-12-02-hsk30-lists.md, D1–D8). Static files in public/hsk/v1, built by
// scripts/build-hsk.mjs from data/hsk/hsk30-2025.tsv. Nothing here is stored: no IndexedDB row, no sync file, no backup.
import type { Note } from '../types';

export const HSK_LEVELS = ['1', '2', '3', '4', '5', '6', '7-9'] as const;
export type HskLevel = (typeof HSK_LEVELS)[number];

/** `public/hsk/v1/index.json`. */
export interface HskIndexFile {
  v: 1;
  list: string;
  built: string;
  total: number;
  levels: { level: HskLevel; file: string; count: number }[];
  /** Old HSK id → new HSK id (ids are frozen; a changed one ships as an alias). */
  aliases?: Record<string, string>;
  /** Example sentences (plan 2026-12-04-hsk-examples D1); absent or malformed = examples off. */
  x?: HskExamplesIndex;
  source: { name: string; url: string; licence: string; attribution: string };
}

/** `index.json` › `x`: where the example files are. `dir` matches /^[\w-]+$/, `chunk` is a positive integer. */
export interface HskExamplesIndex {
  dir: string;
  /** Words per file: a word at position `k` of its level is in `<level>_<floor((k-1)/chunk)>.json`. */
  chunk: number;
  /** Built from the sample shards (local builds), not the real lexicon. */
  sample?: boolean;
}

/** One sentence of an example file. Unknown fields are ignored (additive changes keep v1). */
export interface HskExampleJson {
  /** The sentence (simplified). */
  z: string;
  /** Pinyin of the whole sentence (optional: the device computes it when absent). */
  p?: string;
  /** English, never empty. */
  e: string;
  /** French, never empty. */
  f: string;
  /** Tatoeba sentence id (Tatoeba picks only). */
  t?: number;
}

/** `public/hsk/v1/<dir>/<level>_<c>.json`: HSK id → at most 2 sentences, keys in syllabus order. */
export interface HskExampleFile {
  v: 1;
  level: HskLevel;
  c: number;
  w: Record<string, HskExampleJson[]>;
}

/** An example sentence as the UI uses it. */
export interface HskExample {
  zh: string;
  py?: string;
  en: string;
  fr: string;
  /** Tatoeba sentence id. */
  t?: number;
}

/** One word of a level file. Unknown fields are ignored (additive changes keep v1). */
export interface HskWordJson {
  /** Syllabus index, 1…11000. */
  n: number;
  /** Id (D3): `v:${word}|${toneless}`, plus `~<tones>[.<homograph>]` in collision groups. */
  i: string;
  /** Simplified hanzi. */
  w: string;
  /** Main reading as printed. */
  p: string;
  /** Numbered main reading (`ai4`, `ba4 ba5`). */
  q: string;
  /** Numbered alternative readings (谁 shui2, 熟 shou2). */
  pa?: string[];
  /** Part of speech as printed (动、（名）). */
  pos?: string;
  /** Further levels the syllabus lists the word in. */
  also?: HskLevel[];
  en?: string;
  /** Written French definition. */
  fr?: string;
  /** French from CFDICT. */
  fa?: string;
}

/** `public/hsk/v1/<level>.json`, words in syllabus order. */
export interface HskLevelFile {
  v: 1;
  level: HskLevel;
  w: HskWordJson[];
}

/** Where an HSK word sits in the lists. */
export interface HskRef {
  level: HskLevel;
  /** Syllabus index. */
  n: number;
  /** Position in its level, from 1 (shown in the id column). */
  k: number;
  /** Printed main reading. */
  p: string;
  pos?: string;
  also?: HskLevel[];
}

/** A difference the link rules met between an HSK row and a workbook word (Import report). */
export interface HskLinkIssue {
  n: number;
  hanzi: string;
  /**
   * reading: linked, tones differ · erhua: linked, erhua only · unlinked-reading: same word, another reading, not linked ·
   * ambiguous: several workbook words could match, not linked.
   */
  kind: 'reading' | 'erhua' | 'unlinked-reading' | 'ambiguous';
  /** His pinyin. */
  yours?: string;
  /** The syllabus pinyin. */
  hsk: string;
}

/** The HSK words of this device, linked to the workbook. */
export interface HskBook {
  /** Every HSK word (loaded so far), syllabus order; `refs` is aligned with it. */
  notes: Note[];
  refs: HskRef[];
  /** HSK id → workbook note id. */
  link: Map<string, string>;
  /** Linked HSK ids that differ from their workbook id, plus index.json aliases. */
  aliases: Record<string, string>;
  /** Id of the note shown (workbook or HSK) → its HSK rows. */
  byNote: Map<string, HskRef[]>;
  issues: HskLinkIssue[];
}
