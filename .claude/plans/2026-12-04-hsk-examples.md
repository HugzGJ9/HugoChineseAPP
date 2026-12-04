# HSK example sentences: two per word, on the card back and at the top of the word panel

2026-12-04 · architect plan (static data format, build pipeline, src/lib) · status: planned

## Goal
Every HSK 3.0 word gets two example sentences on the review card back and at the top of the word panel, above
Dictionary. Each sentence shows hanzi with tappable words, a pinyin line, and the translation in the app-wide EN | FR
language. A sentence comes from Tatoeba when a short, safe one exists. Otherwise it comes from rows written by Claude and
committed per level. Coverage can be partial and grows batch by batch.

## Current state
- HSK notes come from `public/hsk/v1/<level>.json`. All 7 files load before `ready` (hsk30 D12) and already total
  1.58 MB raw, at the 1.6 MB warning line. `src/lib/hsk/load.ts` sets `examples: NONE`.
- `scripts/build-hsk.mjs` runs after build-lexicon and build-defs, and reads only `e` and `f` from the `dict/w` shards.
  The shards also hold:
  - `x`: the top 6 strict-match sentences per word, in quality order (native owner, audio, OK tag, then both
    translations, then length near 12 Han, then id);
  - `xr`: per-reading lists for polyphones (EXP-6). A list with fewer than 2 sentences, or equal to `x`, is omitted;
  - `s`: the sentences, as `[id, zh, en, fr]`.
- Deploy restores the lexicon from a monthly cache. data.yml rebuilds it from Tatoeba on branches. Cloud sessions can read
  Actions logs (`gh run view --log`) but cannot download artifacts.
- Word panel (`ExplainView`): Your list / HSK list → Dictionary → Characters + Similar → Examples (Tatoeba via
  `lookupWord`, each with a "Tatoeba ↗" link). Card back (`VocabBack`): `note.examples` (Excel) as plain lines.
- `ZhBlock` (`ZhLine.tsx`) shows tappable words, audio, a pinyin line and a translation. The pinyin is either passed in
  or computed on the device with pinyin-pro.

## Decisions
- **D1 Examples live in separate files, never in the level files.**
  - Files: `public/hsk/v1/x/<level>_<c>.json`, with `c = floor((k−1)/200)`, where `k` is the position in the level
    (`HskRef.k`). Entries are keyed by HSK id. `index.json` gets the additive field `x: { dir: "x", chunk: 200 }`.
  - Why: the level files load at boot, and 22,000 sentences would add about 4.5–5 MB raw.
  - Why chunks by position: a Cards or Review session touches 1–2 files, and a written batch for one level changes only
    that level's files.
  - The existing `**/*.json` glob precaches them, so examples work offline with no service-worker change.
- **D2 The Tatoeba pick happens in build-hsk, from the shards.**
  - build-hsk runs on every build, after the lexicon (fresh in data.yml, from cache in deploy).
  - The shards already hold the strict-match lists in quality order. Picking inside build-lexicon would tie the
    dictionary cache to the HSK list.
  - Cost: candidates are each word's top 6, per reading. That is enough, because that order is the quality ranking.
  - Local builds: with no shards, written rows only. With `LEXICON_SAMPLE=1`, picks come from the fixtures, the index
    gets `x.sample: true`, and the report says SAMPLE.
  - Coverage never fails a build.
- **D3 Readings: never guess.**
  - R is the CC-CEDICT reading that `pickGloss` already chose for the row (`g.reading`).
  - One distinct CC-CEDICT reading → the candidates are `x`.
  - Several readings → only `xr[R]`. When that list is missing, there is no Tatoeba pick (gap reason `reading`).
  - Several syllabus rows with the same word and the same reading (本1/本2, 两 HSK 1/4, 和 HSK 1/7–9) → no Tatoeba pick
    (reason `homograph`): a Tatoeba sentence can't tell which sense it shows.
  - Side effect: because the lexicon omits lists equal to `x` (EXP-6), a few safe polyphones land in the gap list.
    Accepted; see Follow-ups.
- **D4 Which Tatoeba sentences can be picked, and in what order.**
  - Eligible: the sentence has both `en` and `fr`; its Han count is within the level bounds (TSV section) and at least
    the word length + 2; its id is not in `data/hsk/examples/skip.tsv`.
  - Order: first the sentences whose words are all of the row's level or lower (the D7 segmentation), then the rest.
    Each group keeps shard order.
  - Why: an HSK 1–3 learner should not meet HSK 6 words in the two featured sentences when one of the best 6 avoids them.
- **D5 Written rows first, then Tatoeba; two per word.**
  - A word's written rows (at most 2) always count. Tatoeba fills the slots left. Display order: Tatoeba, then written.
  - So a written sentence is never pushed out when Tatoeba grows. Two written rows replace bad picks, and `skip.tsv`
    drops a single bad one.
  - The lead writes only from the gap list, so Tatoeba is used wherever it has a sentence.
- **D6 Each sentence stores its pinyin (`p`).**
  - Written rows: as authored, after validation.
  - Tatoeba picks:
    1. pinyin-pro, with the app's options (as `examplePinyin` in `lexicon.ts`);
    2. at each occurrence of the word, its syllables are replaced with the row's reading unless `readingClass` gives
       exact, sandhi, erhua or neutral;
    3. multi-character HSK words with a single syllabus reading take that reading (péngyou), as `overlayKnown` does;
    4. the result is formatted by the app's `sentencePinyin`, which moves to `pinyin.ts` so the script can import it.
  - Why: the card back never loads pinyin-pro, and a polyphone (还 huán) never shows its other reading.
  - With no pinyin-pro at build time, `p` is left out and `ZhBlock` computes the pinyin on the device (its current
    fallback).
- **D7 Written rows are committed TSV (format below).**
  - One function validates them. Three places call it: build-hsk (a hard failure), `npm test` (a data test) and the
    lead's checker.
  - It checks the structure, the length, the strict match, the word's reading, and that the vocabulary is of the
    word's level or lower.
  - Segmentation is a deterministic DP over the 11,000 HSK words, without `Intl.Segmenter`, so a cloud session and CI
    give the same verdict.
- **D8 The gap list goes into the data.yml log.**
  - The file is `hsk-report/examples-gaps.tsv`: the rows with fewer than 2 sentences.
  - data.yml prints it in its own step, and the lead reads it with `gh run view --log`.
- **D9 UI: HSK-only notes only.**
  - An HSK-only note has `hsk.byNote` refs and no workbook `refs`. Hugo's Excel words keep their panel and card back
    as they are.
  - Panel: a new section "Examples" sits right after the HSK list block, above Dictionary. The old bottom section
    becomes "More examples" and drops the sentences shown above.
  - Card back: the same blocks, under the meaning.
  - Both places use `ZhBlock` (tappable words, audio, pinyin line, translation in `store.lang`). No source label on
    either kind; the Tatoeba credit in About covers them.
- **D10 Compatibility: nothing is stored or synced.**
  - No Dexie bump, no kv or localStorage key, no change to sync files or backups. `v:` ids are only read.
  - The level files stay byte for byte the same.
  - The `index.json` change is additive: the old `parseHskIndex` rebuilds the object and drops unknown fields, and old
    apps never fetch `x/`.
  - Same origin, so the CSP is unchanged.

## Data formats
**`index.json`**: adds `"x": { "dir": "x", "chunk": 200 }`, plus `"sample": true` when built from sample shards. The
client uses it only if `dir` matches `/^[\w-]+$/` and `chunk` is a positive integer. Otherwise examples are off, and the
index still loads.

**`x/<level>_<c>.json`** (e.g. `1_0.json`, `7-9_27.json`)
```json
{ "v": 1, "level": "4", "c": 0,
  "w": { "v:爱|ai": [ { "z": "我爱我的家。", "p": "wǒ ài wǒ de jiā.", "e": "I love my family.", "f": "J'aime ma famille.", "t": 123456 } ] } }
```
- `z`: the sentence. `p`: pinyin (optional). `e`, `f`: translations, never empty. `t`: Tatoeba id (picks only).
- Keys follow syllabus order; at most 2 entries per word. Words without examples are left out.
- Every chunk of every level is written: 56 files, and an empty `w` is fine. No build date.
- Additive fields keep `v: 1`.

**Written rows: `data/hsk/examples/<level>[-<part>].tsv`**
- `<level>` is 1…6 or `7-9`. `<part>` is `[a-z0-9]+`, used to split 7–9 into batches (`7-9-a.tsv`).
- UTF-8 (read as NFC), LF line ends, tab-separated. `#` lines and blank lines are ignored.
- The first other line is the header, exactly `id	zh	pinyin	en	fr`.
- A file holds only ids of its level. An id has at most 2 rows across all files.

| Column | Content | Checked (each failure: `file:line id: message`) |
|---|---|---|
| `id` | HSK id copied from the gap list: `v:爱\|ai`, `v:只\|zhi~3` | exists, or is an `old` id in `aliases.tsv` (read as its new id, with a warning); belongs to the file's level; at most 2 rows |
| `zh` | Simplified Han and only these punctuation marks: `，。！？、：；“”‘’（）《》…—·`. No digits, no Latin letters, no spaces. Ends with `。`, `！` or `？`, optionally followed by `”` or `’` | Han count within bounds; contains the word as a word (strict match, below); vocabulary of the word's level or lower (below); not the same `zh` twice for one id |
| `pinyin` | Whole sentence, lowercase, tone marks only (no tone numbers). Syllables of a word are written together; words are separated by spaces, as in the app's lines (`wǒ měitiān qī diǎn qǐchuáng.`). Apostrophe inside a word before a, o, e (`xī'ān`). 一 and 不 take the tone they have in context (`yí gè`, `bú shì`). Neutral tone has no mark. Punctuation is ASCII `, . ! ? : ; " ( )`, attached to the word before it | Only letters, the marked vowels, ü, space, apostrophe and that punctuation. `parseTranscription` (lexicon-lib) gives exactly one syllable per Han character. At every occurrence of the word, `readingClass(row.num, syllables, word)` is `exact`, `sandhi` or `erhua` |
| `en` | Natural English, one line | not empty, ≤ 120 characters |
| `fr` | Natural French, one line | not empty, ≤ 140 characters |

**Length bounds (Han characters).** These apply to written rows and to Tatoeba picks. The minimum is also always at least
the word length + 2.

| Word level | 1–2 | 3–4 | 5–6 | 7–9 |
|---|---|---|---|---|
| Han characters | 4–14 | 5–16 | 6–20 | 6–22 |

**Segmentation and the vocabulary check** (pure, `scripts/hsk/examples-lib.mjs`)
- **Lexicon:**
  - The word lexicon maps each HSK word to its rows. A row's level is the lowest of its `level` and `also` levels.
  - `charLevel` maps each character to the lowest level of any HSK word that contains it.
- **Splitting a sentence:**
  - Each run of Han characters is cut into pieces. A piece is an HSK word of 2–8 characters (any level) or a single
    character.
  - Choose, in order: the fewest pieces; then the fewest pieces above level L; then the longest first piece.
- **Above level L** means one of:
  - an HSK-word piece whose level is above L. For written rows, the level is read from the sentence's pinyin: the
    lowest level of the rows whose reading matches (`GOOD_CLASSES`), else the lowest level of all rows;
  - a single non-word character whose `charLevel` is above L or missing.
  - Pieces equal to the word itself are exempt.
- **Examples of what passes and fails at L = 1:**
  - 没 passes (it is in 没有, HSK 1).
  - 王 fails (no HSK 1 word contains it).
  - 小姐 fails (HSK 5).
  - 还 read huán fails (HSK 3).
- **Strict match** (as D6 of word-panel-settings):
  - A word of 1–2 characters must be one piece. So 会 fails in 明天开会, and passes in 我会说中文.
  - A word of 3+ characters only has to appear somewhere in the sentence.

**`data/hsk/examples/skip.tsv`**: header `t	reason`. Tatoeba sentence ids that are never picked. Header only for now.

**`hsk-report/examples-gaps.tsv`**: rows with fewer than 2 sentences, sorted by `n`. Header
`n	level	id	word	pinyin	pos	en	fr	need	have	why`:
- `fr`: the written French definition, else the CFDICT gloss.
- `need`: 1 or 2.
- `have`: the sentences already shown, joined with ` | `.
- `why`: why Tatoeba fell short, one of:
  - `nolexicon`: no shards, or sample shards;
  - `none`: too few sentences in the word's list;
  - `reading`: D3;
  - `homograph`: D3;
  - `filtered`: candidates exist but failed D4.

## Gap size (estimate)
No per-HSK-word counts exist yet. The last data.yml run (2026-12-03) gives these totals:
- 37,665 Tatoeba sentences with a translation.
- 22,929 of them used as examples, by 15,854 CC-CEDICT words.
- 1,186 polyphones, of which 221 have reading lists.

My rough estimate of the words with fewer than 2 eligible sentences:
- HSK 1–3: about 100 (polyphones without a reading list, homographs such as 两, 点, 和).
- HSK 4: about 150. HSK 5: about 500. HSK 6: about 800.
- HSK 7–9: 3,500–4,000.

That makes about 5,000 words and roughly 9,000 sentences to write, three quarters of them for 7–9 (±40%). The first
data.yml run after WP1 gives the exact table.

## Size and speed
- `x/` at full coverage: about 4.5–5 MB raw, about 1.7 MB gzip, in 56 files of at most about 100 KB each.
- The build warns above 6 MB raw in total or 150 KB in one file. With CI set, it fails above 9 MB.
- Level files, boot and `e2e/perf.py` budgets are unchanged. The precache gains 56 entries, downloaded once and again
  only when a file changes.
- Opening a panel or a card back loads at most one file (from the precache), memoised for the session.

## Questions for Hugo
- **Q1.** Tatoeba sentences are picked again each time the dictionary is rebuilt (about monthly), so a word's Tatoeba
  sentence can change. Is that fine?
  - **Default: yes.** A sentence he wants gone goes into `skip.tsv`; one he wants replaced gets written rows.
  - The alternative is to freeze the picks: the lead commits them once from the log, and the build prefers them.

## Work packages

### WP1 — Pipeline: picks, written rows, files, report (engineer, opus)
**Owns:**
- New: `scripts/hsk/examples-lib.mjs`, `scripts/hsk/examples-lib.test.mjs`, `scripts/hsk/check-examples.mjs`,
  `scripts/hsk/examples-data.test.mjs`, `data/hsk/examples/README.md`, `data/hsk/examples/skip.tsv`.
- Edits: `scripts/build-hsk.mjs`, `scripts/build-hsk.test.mjs`, `scripts/hsk/hsk-lib.mjs` (exports only, if needed),
  `src/lib/pinyin.ts`, `src/lib/import/build.ts`.

**Interfaces** (`examples-lib.mjs`, no I/O)
```js
export const PER_WORD = 2, CHUNK = 200;
export const BOUNDS = { 1: [4, 14], 2: [4, 14], 3: [5, 16], 4: [5, 16], 5: [6, 20], 6: [6, 20], '7-9': [6, 22] };
export const chunkFile = (level, k, chunk = CHUNK) => `${level}_${Math.floor((k - 1) / chunk)}.json`;
export function hskLexicon(rows) /* → { words: Map<word, row[]>, charLevel: Map<char, levelIdx>, homographs: Set<id> } */;
export function segmentHsk(zh, lex, level, { syls } = {}) /* → [{ s, start, han, word, above }] */;
export function parseExamplesTsv(text, file) /* → { level, rows: [{ line, id, zh, pinyin, en, fr }] }; throws on header/name */;
export function checkExamples(files, { rows, aliases, lex }) /* → { byId: Map<id, row[]>, problems: string[], warnings: string[] } */;
export function pickTatoeba({ row, entry, sentence, reading, lex, skip, need }) /* → { picks: [{ t, zh, en, fr }], why } */;
export function pickPinyin({ zh, row, lex, pinyin }) /* → string | undefined (D6) */;
```
- `build-hsk.mjs`:
  - `buildHsk({ …, examplesDir = 'data/hsk/examples', pinyin = null })` stays synchronous.
  - The CLI part loads `const { pinyin } = await import('pinyin-pro').catch(() => ({ pinyin: null }))` and passes it
    in.
- `node scripts/hsk/check-examples.mjs [file.tsv …]`: checks every `data/hsk/examples/*.tsv` when no file is given.

**Steps**
1. **Move the pinyin formatter.** Move `sentencePinyin` and its `PUNCT` map from `src/lib/import/build.ts` into
   `src/lib/pinyin.ts`, keeping that file free of imports. `build.ts` re-exports `sentencePinyin`, so `lexicon.ts` and
   the worker keep their imports.
2. **Write `examples-lib.mjs`.** Use the formats and rules in Data formats. Import `parseTranscription` and `hanCount`
   from `lexicon-lib.mjs`, and `readingClass` and `GOOD_CLASSES` from `hsk-lib.mjs`. Homographs are rows that share
   their word and `num` with another row.
3. **`openLexicon().get(word)`** also returns `x`, `xr` and a sentence accessor. Keep the whole parsed shard in the cache.
4. **Inside `buildHsk`:**
   1. Validate the written rows. Any problem joins the hard failures and is thrown before anything is written.
   2. Per row, in syllabus order: take the written rows, then `pickTatoeba` with `reading = g.reading` from the gloss
      step and `need = 2 − written`. Display order is Tatoeba, then written (D5).
   3. Build `p` for each pick with `pickPinyin`.
   4. Build the 56 `x/` files and `index.x`.
   5. Record the `why` value for every row that is short.
5. **Report.** Insert this block right after the "Coverage:" line of `summary.txt`, so it falls within the 60 lines
   printed to stdout:
   - per level: words with 2, 1 and 0 sentences; written and Tatoeba sentence counts; sentences still needed;
   - the `why` counts;
   - the `skip` ids used;
   - the written files and rows;
   - `x/` raw and gzip size, and the biggest file;
   - whether pinyin-pro was available, and the lexicon state.

   Also write `hsk-report/examples-gaps.tsv`.
6. **Budget** (Size and speed): warnings, plus `ciFail` above 9 MB. `writeHsk` creates `x/` inside the staged folder.
7. **`check-examples.mjs`:**
   - Prints problems as `file:line`, then written coverage per level (ids with 1 and with 2 rows). Exits 1 on any problem.
   - When pinyin-pro is installed, it adds warnings where its reading differs. It ignores the word itself, 一/不 tone
     changes and neutral tones, and shows at most 50.
8. **`data/hsk/examples/README.md`:**
   - The format and bounds, the checker command, and the lead's loop (Content section).
   - Writing guidance:
     - everyday, natural Mandarin, using the word in its HSK meaning and part of speech (`pos`, `en`);
     - when possible, the two sentences show different uses;
     - no names (pronouns, family words, 老师, 朋友 instead); numbers in hanzi;
     - translations natural, not word for word.

**Tests**
- `examples-lib.test.mjs`:
  - **Segmentation:** 我|会|说|中文; 明天|开会; the tie-break that prefers fewer above-level pieces; 没, 王, 小姐 and
    还 hái/huán at L = 1.
  - **Strict match:** a 1–2 character word as a piece; a 3+ character word anywhere.
  - **Reading:** 还; 一个 read yí (sandhi passes); 地方 written dìfāng against dìfang (fails); 一点儿 yìdiǎnr.
  - **Pinyin:** count mismatch, a tone digit, uppercase, a character not allowed.
  - **Bounds:** per level, and the word length + 2.
  - **`zh` rules:** a digit, Latin letters, a space, no final mark.
  - **TSV:** bad header, column count, 3 rows for one id, the same `zh` twice, unknown id, an alias id accepted, an id
    from another level, a file name that matches no level.
  - **`pickTatoeba`:** one reading → `x`; several → `xr[R]`; no list → `reading`; homograph; the `en`/`fr` and length
    filters; skip; in-level sentences first; dedupe against written `zh`.
  - **`pickPinyin`** with a fake pinyin function: 还 forced to huán; 一个 keeps yí; 朋友 → péngyou; 行 inside 银行 not
    forced when the word is 行 xíng.
  - **`chunkFile`:** k = 1, 200 and 201; `7-9` with k = 5600 → `7-9_27.json`.
- `build-hsk.test.mjs`, with synthetic shards that hold sentences, `x` and `xr`, plus a written TSV and a `skip.tsv` in
  the temp folder:
  - the `x/` files (names, keys, contents, no date), `index.x`, the gap rows and their `why` values, the report lines;
  - an invalid written row throws, and nothing is written;
  - with no shards, written rows only; with sample shards, `x.sample`;
  - the level files are byte-identical to a build without examples.
- `examples-data.test.mjs`: every committed `data/hsk/examples/*.tsv` passes `checkExamples`. It also passes when there
  are no files.

**Done when**
- `npm test` passes.
- `npm run build` (`LEXICON_SAMPLE=1`) writes `public/hsk/v1/x/` (56 files), and the level files are unchanged.
- The checker passes on the README sample rows and reports each break in a deliberately broken file outside the repo.

### WP2 — Runtime: read the example files (engineer, opus) · parallel with WP1
**Owns:**
- New: `src/lib/hsk/examples.ts`, `src/lib/hsk/examples.test.ts`.
- Edits: `src/lib/hsk/types.ts`, `src/lib/hsk/load.ts`, `src/lib/hsk/load.test.ts`.

**Interfaces**
```ts
// types.ts
export interface HskExamplesIndex { dir: string; chunk: number; sample?: boolean }   // HskIndexFile gains `x?: HskExamplesIndex`
export interface HskExampleJson { z: string; p?: string; e: string; f: string; t?: number }
export interface HskExampleFile { v: 1; level: HskLevel; c: number; w: Record<string, HskExampleJson[]> }
export interface HskExample { zh: string; py?: string; en: string; fr: string; t?: number }
// load.ts
export function hskBase(opts?: LoadOpts): string;   // today's private baseUrl, exported
// examples.ts
export const exampleFile: (level: HskLevel, k: number, chunk: number) => string;   // `${level}_${floor((k-1)/chunk)}.json`
export function parseHskExampleFile(x: unknown, level: HskLevel, c: number): HskExampleFile;   // throws when malformed
export function peekHskExamples(id: string, ref: Pick<HskRef, 'level' | 'k'>): HskExample[] | undefined;
export function loadHskExamples(id: string, ref: Pick<HskRef, 'level' | 'k'>, opts?: LoadOpts): Promise<HskExample[]>;  // never throws
export function setHskExamplesForTests(files: Record<string, unknown> | null | undefined): void;
```

**Steps**
1. `parseHskIndex` copies a valid `x` and drops a malformed one; it never throws because of `x`.
2. `examples.ts`:
   - Reads the `x` settings through `loadHskIndex()` and memoises that promise, forgetting it on failure.
   - Fetches `${hskBase()}${dir}/${exampleFile(…)}` with the same timeout as `getJson`.
   - Parses the whole file and refuses it if anything is malformed.
   - Memoises per file: a promise, plus the resolved map for `peek`.
   - On any failure, returns `[]` and forgets that file, so the next open retries.
   - Logs nothing (devlog rule: no words or ids).

**Tests**
- Parse: a valid file; wrong `v`, `level` or `c`; `w` not an object; an entry without `z`, `e` or `f`; `t` not a number.
- `exampleFile` boundaries.
- An index without `x` → `[]`. An unknown id → `[]`.
- Two ids in the same file → one fetch.
- A failed fetch, then success on retry. `peek` after a load.
- `parseHskIndex` with and without a valid `x`.
- Integration, skipped when `public/hsk/v1/x` is absent:
  - every chunk of every level exists and parses;
  - every id is in its level file, at a `k` that maps to this file;
  - at most 2 entries per id; `e` and `f` not empty.

**Done when:** these tests and `npx tsc --noEmit -p .` pass.

### WP3 — UI: panel, card back, e2e (ui-dev, sonnet) · after WP1 and WP2
**Owns:**
- New: `src/ui/word/HskExamples.tsx`.
- Edits: `src/ui/word/ExplainView.tsx`, `src/ui/review/VocabBack.tsx`, `src/ui/word/word.css`, `src/ui/review/review.css`,
  `e2e/hsk.py`.

**Interfaces**
```tsx
export function useHskExamples(note: Note | null, ref: HskRef | undefined): HskExample[];   // [] while loading or none
export function HskExampleList(p: { list: HskExample[]; lang: Lang; head?: string[] }): JSX.Element;   // ul.hx
export function CardExamples(p: { note: Note }): JSX.Element | null;   // card back; brings its own WordNavHost when none
```

**Steps**
1. **`HskExamples.tsx`:**
   - The hook starts from `peekHskExamples`, then loads in an effect keyed on `note.id`, with a live flag.
   - The list is `ul.wx-card.wx-ex.hx` of `li.wx-row`, each holding
     `<ZhBlock zh pinyin={ex.py} tr={lang === 'fr' ? ex.fr : ex.en} trLang={lang} head={head} />`.
   - No source link.
2. **`ExplainView`:**
   - `top = useHskExamples(hskOnly ? note : null, hskRefs?.[0])`.
   - When `top.length`, put `<section className="wx-sec" aria-label="Examples"><h3 className="wx-h">Examples</h3>…`
     between the `mine` section and `DictionarySection`.
   - `ExamplesSection` gets a `skip` prop (the `t` ids and `zh` of `top`). When `top` is not empty, its heading and
     aria-label become "More examples".
3. **`VocabBack`:**
   - For HSK-only notes (`useApp(s => s.hsk?.byNote.get(note.id))` returns refs and `note.refs` is empty), render
     `<CardExamples note={note} />` after Meaning, Also and Related. Workbook notes are unchanged.
   - `CardExamples` has a small "Examples" label and a left-aligned block inside the centred back.
4. **CSS:**
   - Tokens only; check light and dark.
   - `.hx` spacing goes in `word.css`; `.rv .back .hx` goes in `review.css`.
   - No sideways scroll at 375 px.
   - The global Pinyin chip state (`ex.pyOff`) applies on the card back too.
5. **`e2e/hsk.py`** (desktop 1280 and iPhone 13):
   - Find a word with examples from the served files, HSK 1 first: `index.json` `x`, then the first id in a chunk, then
     its hanzi from the level file. Open it from its tab with the search field.
   - Panel: "Examples" comes before "Dictionary" in DOM order and holds the expected number of `.hx .zb`. The word is
     bold (`.zt-w.head`), and each sentence has a pinyin line.
   - EN → FR changes the translation to `f`.
   - Tapping a word in a sentence pushes a level (Back appears).
   - "More examples" holds none of the top sentences.
   - Review these on that word: the back shows the same sentences.
   - With the switch on and the `make_sample` workbook, a linked word has no `.hx`.
   - If the build has no examples: print `skip` locally; FAIL when `CI` is set.

**Done when:** `e2e/hsk.py` passes against `npm run build && npx vite preview --port 4173` and in CI, and `explain.py`,
`cards.py`, `layout.py` and `perf.py` still pass.

### WP4 — CI: the gap list in the log (release, sonnet; about 10 lines, the lead may do it) · after WP1
**Owns:** `.github/workflows/data.yml`, `README.md`.
1. After "Build the HSK lists", add a step named exactly `HSK example gaps` that runs
   `cat hsk-report/examples-gaps.tsv` (skipped when the file is missing).
2. In "Sizes", add `du -sb public/hsk/v1/x`, the file count, and `tar -cz -C public/hsk/v1 x | wc -c` to `hsk.log`.
   The artifact already copies `hsk-report/*`.
3. README, one sentence: HSK example sentences come from Tatoeba where available, else from `data/hsk/examples`
   (written for this app), built by `scripts/build-hsk.mjs`.

**Done when:** a data.yml run on the branch shows the examples block in "Build the HSK lists" and the rows in
"HSK example gaps", and the Content command extracts them.

### Content — written batches (lead) · after WP1 + WP4 run on the branch; independent of WP3, continues after ship
1. Get the gap list:
   ```
   gh run view <run-id> -R hugzgj9/HugoChineseAPP --log | grep -P '^data\tHSK example gaps\t' \
     | sed -E 's/^[^\t]*\t[^\t]*\t[0-9TZ:.-]+ //' | grep -P '^(n\tlevel|\d+\t)' > /tmp/hsk-gaps.tsv
   ```
2. Level by level (1 → 7–9), write `need` rows per id into `data/hsk/examples/<level>[-part].tsv`.
3. Run `node scripts/hsk/check-examples.mjs <file>` until it is clean, then skim its pinyin warnings.
4. Commit. The next data.yml run gives the remaining gaps.
5. Each batch is data only: `npm test` and the build, plus the lead's spot check of 20 rows. No qa unless code changes.

## Order
- **Batch 1:** WP1 ∥ WP2 (two engineers, in the background). The formats above are their contract.
- **Batch 2:** WP3 (ui-dev) ∥ WP4 (release or lead), after Batch 1.
- **qa:** opus (AGENT-1), once, on the branch.
- **Lead review before merging:** read the first data.yml examples report (counts, `why` values, size), plus 20 random
  picks including the polyphones 还 (huán row), 只 (zhī row), 行, 长 and 得, with their pinyin lines.
- **Content batches:** start as soon as WP1 + WP4 have run on the branch.

## Verification for qa
1. **Unit:**
   - `npm test`: examples-lib, build-hsk, examples-data, `examples.test.ts`, `load.test.ts`.
   - `npx tsc --noEmit -p .`.
   - `npm run build` (sample lexicon), then `npx vitest run src/lib/hsk/examples.test.ts src/lib/hsk/load.test.ts`
     (integration on the built files).
2. **Pipeline:**
   - Run `check-examples.mjs` on a broken TSV outside the repo, with: a wrong reading (还 huán for hái), an above-level
     word, 会 in 开会, a digit, uppercase pinyin, 3 rows for one id, and an id from the wrong level. Each must be reported
     with `file:line`.
   - A good row passes.
   - `npm run build` fails on a bad row committed into a temp copy.
3. **Data (data.yml run on the branch):**
   - The examples block per level, the `why` counts, and the gap rows extracted with the Content command.
   - `x/` within budget.
   - In spot checks, no polyphone shows the other reading.
   - The level files (`public/hsk/v1/<level>.json`) are byte-identical to a main build with the same shards: examples
     never go into them.
4. **Browser** (`npm run build && npx vite preview --port 4173`): `e2e/hsk.py`, `explain.py`, `cards.py`, `layout.py`,
   `offline.py`, `perf.py` (budgets unchanged).
5. **Desktop 1280:**
   - Examples appear right below HSK list and above Dictionary.
   - EN | FR swaps the translations.
   - A tapped word opens a level, and Back returns.
   - "More examples" has no duplicates.
   - In Review, the card back shows the examples. Grade keys do nothing while a tapped word's sheet is open (`inDialog`).
   - A linked workbook word looks as before.
6. **iPhone 13 emulation, then Hugo's iPhone after deploy:**
   - The card back wraps with no sideways scroll, and the panel is readable at 375 px.
   - After the service-worker update finishes, in airplane mode, a word never opened before still shows its examples
     (precache).
7. **Data compatibility:**
   - Dexie stays at version 1. No new kv or localStorage keys (compare before and after). No change to sync or backup
     code paths.
   - `dist/sw.js` lists `hsk/v1/x/*.json`.
   - The `parseHskIndex` from main parses the new `index.json` (`git show main:src/lib/hsk/load.ts` into a temp test).
   - CSP unchanged.

## Lead follow-ups (after ship)
- **`docs/decisions.md`:** add HSK-4 "Example sentences": separate `x/` files; picks in build-hsk with the reading rules;
  written rows first; the TSV format and checks; nothing stored.
- **`src/lib/CLAUDE.md`:** the HSK row mentions `examples.ts`.
- **`src/ui/CLAUDE.md`:** test hooks `.hx`, sections "Examples" / "More examples".
- **`data/hsk/examples/README.md`** stays the writers' reference.
- **Not in scope, candidates for later:**
  - keep `xr` lists equal to `x` in the lexicon (recovers a few polyphones; needs an index flag);
  - a translation patch file for Tatoeba sentences missing `fr`, if `filtered` is large;
  - examples for linked workbook words that have no Excel examples;
  - the two sentences in the Cards drill answer view (today Cards shows them through the panel).
