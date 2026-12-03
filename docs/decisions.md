# Durable decisions

<!-- The decisions every future change must respect, pulled out of the plans so nobody reads 900-line plans to find
     them. One entry = the rule, why, source. Global ids (AREA-n) so "see D2" is never ambiguous. Plans live in
     .claude/plans/; the source column names the plan and its local decision id. -->

## Storage
- **STORE-1. Dexie stays at v1; new data goes into `kv` rows and optional fields.** A version bump closes the IndexedDB
  connection of any old-version tab still open, and its next write throws. Bump only when an index must change, with an
  upgrade; `db.on('versionchange')` already asks old tabs to reload. Source: roadmap D2, word-status D3, connected-saving D11.

- **STORE-2. Derived cards are memoised per word** in kv `cardsMemo`, a device-only cache: reused only when the word's
  fingerprint (kind, studied, seed, its events and marks in the resolved views) and the env (engine settings, time zone,
  app build) match; only full-list derivations (start, `rebuild()`) write it; never synced or backed up; older versions
  ignore it; deleting it costs one replay. Source: boot-and-guards D1–D4, 2026-11-26.

## Events, marks and the engine
- **ENG-1. Events carry their month (`ReviewEvent.mo`), frozen at record or merge time.** Grouping by `e.mo ?? monthKey(e.t)`
  makes merges independent of the reader's timezone. `mo` is never written into files: the path carries the month.
  Source: roadmap D1.
- **ENG-2. Marks are their own append-only stream (`marks/<dev>/<YYYY-MM>.json`), not review events.** Old clients would
  either reject a whole events file or replay a mark as a real review. Marks apply to a note, ids are never reused, undo
  deletes only this device's own mark. Replay: `deriveCards(notes, events, seeds, settings, marks)`.
  Source: word-status D1, D2, D4.
- **ENG-3. Status (`WordStatus`: new, studying, notknown, mastered) is separate from FSRS.** Review and practice never set
  a status; status marks (`st:*`) are no-ops in the engine, so the golden snapshot is unchanged. Source: sheets D1, D2.
- **ENG-4. ts-fsrs is pinned (6.0.0) and guarded by a golden replay test.** Any bump that changes scheduling fails CI.
  Source: roadmap D8.
- **ENG-5. The Wrong label is two mark kinds, `flag:wrong` and `unflag:wrong`,** in the marks stream (ENG-2): per note
  the latest by (t, id) wins; set by a wrong Cards answer, cleared only by Hugo (an `unflag` mark, never `undoMark`).
  It never changes a status or a card and never reaches the workbook. No format bump: older versions keep unknown kinds
  (`decodeMarks`) and ignore them (`applyMark`, `latestMarks`, `markStatus`). Source: mobile-ux D6.

## Sync
- **SYNC-1. Each device writes only its own monthly files; a file is authoritative for its device and month.** Every
  remote file is parsed and merged in its own try/catch and keeps its old sha on failure; rebuild once after all merges.
  Source: roadmap D5, word-status D2.
- **SYNC-2. Formats are versioned and read by column name.** A file with `v > 1` (or vocab `version > 1`) is not applied
  and shows "Update the app"; unknown mark kinds are kept but ignored. Source: roadmap D8, word-status D2.
- **SYNC-3. One sync run at a time per device (Web Lock `hz-sync`); tabs tell each other over BroadcastChannel `hz`.**
  A review and its dirty stamp are written in one transaction; the stamp is monotonic. Source: roadmap D3, D4.
- **SYNC-4. Shared prefs travel inside `settings.json` as the additive `prefs` field.** Old clients keep unknown fields,
  so prefs survive a round trip. Device-only prefs (voice, rate, modes) are not synced. Source: word-status D7.
- **SYNC-5. GitHub and the OneDrive app folder hold the same files with the same bytes**, behind the `SyncStore`
  interface (`syncstore.ts`); OneDrive uses flat names in `data/`. Writes use If-Match or "must not exist"; conflicts
  retry once. Source: connected-saving D9.

## Import and Excel
- **XL-1. Suspicious imports are held, not applied** (big note drop, a sheet gone or halved). Hugo picks old or new; a
  rejected hash isn't asked again. Applies only to local imports. Source: roadmap D6.
- **XL-2. Renames keep history through `VocabFile.aliases`, resolved in memory only.** DB rows and uploaded files keep
  raw events; events are never rewritten. Source: roadmap D7.
- **XL-3. Hugo's change wins over the Excel colour when newer** (`colourSince` per row; no previous map → t = 0, so his
  marks win). All devices share one import history keyed by the workbook's quickXorHash. Source: sheets D3,
  connected-saving D2–D4.
- **XL-4. Where statuses are written:** with Microsoft sign-in, into the real workbook; without it, into the PC copy
  `<stem> (app).xlsx`, rebuilt from the original's bytes (the original is only read there). Source: sheets D5,
  connected-saving D5, D13.
- **XL-5. Write-back is a stateless projection plus write intents.** Only status fills change; every upload uses
  If-Match from the metadata just read; a backup goes to the app folder first (newest 4 kept); intents stop the app's own
  write from being read as an Excel edit; `WorkbookChangedError` stops a row being coloured if it doesn't hold the
  expected word. Source: connected-saving D5–D7.

- **XL-6. Vocab sheets may carry "Don't confuse" and "Register" columns** → additive `Note.confuse` / `Note.register`.
  Excel is the only source (written by Claude in chat, pasted by Hugo, never in the repo). Line format
  `词 | register | usage FR | usage EN`; register = 口语 / 书面 / 中性 (lenient reader shared with the 语法 Register
  column). Old app versions ignore the fields. Source: word-panel-settings D3–D5, 2026-11-27.

## Microsoft
- **MS-1. Sign-in is a small PKCE client by top-level redirect: no MSAL, no popups, no iframes.** Popups open outside the
  iOS Home Screen app and Safari blocks iframes. Tokens stay in kv `msAuth`, never synced or backed up.
  Source: connected-saving D8.
- **MS-2. Whole-file round trips; changes found by polling item metadata.** The Excel workbook API doesn't exist for
  personal accounts and webhooks need a server. Source: connected-saving D1.

## Explain
- **EXP-1. The Claude key lives on one device only** (kv `claudeKey`): never in prefs, sync files, backups, the link key,
  React state or logs. One key per device. Source: word-explain D5.
- **EXP-2. Explanations are cached per (note, language) in kv `ex:*` and synced as `explain/<dev>/<YYYY-MM>.json.gz`**,
  with their own dirty queue so old versions never touch it. Source: word-explain D6.
- **EXP-3. Explanation fields are additive; the explain file stays v1.** Prompt v2 adds `confuse` (near-synonyms with
  when-to-use and a contrasting pair) and keeps writing `nuance` (filled from `confuse`) so older versions still show
  Close words. Words not in his list never reach Claude. Source: word-panel-v2 D10.
- **EXP-4. Offline lexicon trees are versioned and reused together.** `dict/w` (words, 128 shards) and `dict/c`
  (characters → common words, plus `n` similar-meaning rows, 64 shards) are rebuilt together when either is unusable;
  common/similar words need a CEDICT entry, rare proper nouns (Tatoeba < 10) and slang/dialect/old words are left out.
  Source: word-panel-v2 D9, D11.

- **EXP-5. No Claude in the word panel (2026-11-27).** The panel shows Dictionary, Characters, Similar words, Examples;
  similar words come from his groups/sets, then `Note.confuse`, then the offline dictionary, with a crown for 口语.
  `lib/explain` and the `explain/` sync files stay (old devices still read and write them); the stored key is removed
  once per device. Source: word-panel-settings D1–D4.

- **EXP-6. Tatoeba examples: strict match, quality, reading lists (2026-11-27).** A 1–2 character word counts only as a
  whole segment (Intl.Segmenter, re-split into CC-CEDICT words); sentences with a doubtful tag are dropped; native owner,
  audio and OK tag rank first. Polyphones get additive `xr: {reading: [ids]}` next to `x` (x stays the overall list for
  old versions; an xr list equal to x is omitted); the index carries `xr: true`. No usernames in shards.
  Source: word-panel-settings D6–D8.

## Grammar
- **GRAM-1. Grammar content comes from extra columns of the 语法 sheet** (HSK, Family, Title EN/FR, Definition EN/FR,
  Use EN/FR, Register, Sentences) into the additive `Note.grammar`; Excel is the only source, nothing grammar-specific
  is stored or synced apart from the notes themselves. Header names avoid "Meaning FR" and "Examples", which map to
  other fields. Source: grammar-content D1–D2 (supersedes grammar-window D1, D3).
- **GRAM-2. Grammar reads in one language, the app-wide EN | FR** (`store.lang`, same switch as the word panel); no
  中/FR/EN switch, nothing shown twice, the other language only as a tagged fallback. List filters (HSK, family, status)
  are device-only (`hz.gr.f`, never synced). Source: plan 2026-11-22-grammar-v3 D1, D3.

## Quick memory
- **QUICK-1. The Quick card session is device-only UI state** (localStorage `hz.qm.cards`, plus `hz.qm.seed` and
  `hz.qm.answer`): not a shared pref, not backed up, never synced, and never a source of truth. It only restores the deck
  after a tab switch or reload; typed answers record no review events except "Send to reviews". Typed verdicts are right
  or wrong only (`tones` and `near` count as wrong). Source: quick-typed D1–D3.
- **QUICK-2. Sheets is the one list; Cards is the drill.** The Quick tab and screen and the word panel's Practise tab are
  gone (`#/quick` redirects to `#/sheets`). Cards runs at `#/cards?sheet=&status=&at=` on the focus shell, built from the
  same `filterRows`/`allRows` as the list, with Hanzi, Pinyin (tone digits or full), French or Draw answers. QUICK-1 still
  holds for its session. Source: mobile-ux D5, D11.
- **QUICK-3. Cards answers by Type, Choose or Flip** (device pref `hz.cards.by`, not backed up, default Type; Draw has
  its own pad). Choose = 4 options from the deck (`pickChoices`: never two that read the same, stable per card and round);
  Flip = Show answer, then Not known / Known, which move on at once (Anki). All three count right/wrong as before: a miss
  sets the Wrong label, never a status. Layout: card at the top filling the space, dock above the keyboard; on iOS the
  field is focused without a page pan (`useNoPan`, keyboard.ts). Source: Hugo, 2026-11-25 (iPhone keyboard hid the card).

## Interface
- **UI-1. One meaning per colour.** Controls are ink (`--accent`: black in light, white in dark, text on it
  `--on-accent`); red is only `--wrong` (wrong verdicts, Again, leech, mistakes); statuses follow the Excel colours
  (Mastered green, Not known yellow, Studying blue, Not studied grey); tones 1–4 use orange, cyan, violet and magenta,
  tone 5 grey. `src/ui/colours.test.ts` enforces WCAG ≥ 4.5:1 for text tokens and CIEDE2000 ≥ 15 between every tone
  and every status or wrong colour, in both themes. Supersedes the ios-design spec §5 red rule. Source: mobile-ux D1–D2.
- **UI-2. The list answer field leaves no trace.** Sheets rows check hanzi, tone digits or pinyin (`src/lib/answer.ts`)
  and turn green or red; nothing is written to marks, events, prefs or storage, and statuses never change.
  Source: mobile-ux D10.
- **UI-3. Tab screens stay mounted.** Sheets, Grammar and Settings are kept in `<Activity>` once visited (hidden with
  display: none), and each keeps its page scroll; route changes are transitions and screen chunks preload when idle.
  Screens close what they portal to `<body>` in an effect cleanup, and no per-row code reads layout at mount. Under
  "Try new animations" every transition update starts a View Transition, so background work in a screen uses plain
  updates. Source: page-stability D1–D3, 2026-11-26.

- **UI-4. Settings = Your workbook + Audio; the rest under Settings › Advanced** (`#/settings/advanced`, same kept-mounted
  screen). Claude, Offline and Look and feel sections are gone; the motion switch was turned off once per device.
  Source: word-panel-settings D9–D10, 2026-11-27.

- **DIAG-1. Device log** in kv `devlog` (60 entries): uncaught errors and the store's sync, Excel, folder and Microsoft
  warnings, scrubbed when captured (no words, names, accounts or keys), device-only, never synced or backed up; Settings ›
  Advanced › About › Copy diagnostics. Source: boot-and-guards D11, 2026-11-26.

## Agent team
- **AGENT-1. Review strength follows data risk.** qa runs on opus for batches that touch `src/lib`, sync files or
  stored shapes, and on sonnet otherwise; the architect runs at max effort only for data, sync or stored-format plans
  (high otherwise). Opus-written data code was being checked by a weaker model than the one that wrote it.
  Source: CLAUDE.md "How work is run", 2026-11-20.
- **AGENT-2. Fable is an escalation step, never a default:** only for architect or engineer on data/sync/format work,
  after opus fails twice. The app is small; the top tier pays off only where a mistake could lose Hugo's data.
  Source: CLAUDE.md "How work is run", 2026-11-20.


## 2026-11-29 — Written word definitions
Short definitions + one usage line per word (EN/FR) live in `data/defs/*.tsv` (generic HSK words, no personal data), built to `public/dict/d/` (16 shards, code-point sum % 16). The panel prefers them over the dictionary; missing words fall back to `shortDef` of CC-CEDICT/CFDICT. Additive: old app versions ignore `dict/d`.

## 2026-11-30 — Similar words are written, not guessed
Near-synonyms come from `data/similar/*.tsv` (written per word, with a line saying how each differs), built into `dict/d` as
an additive `s` field. Matching dictionary glosses gave unrelated or wrong-reading words (造成 → 使得 "usable", 创造), so the
dictionary list is only a fallback for words without a written definition. A word with no true near-synonym gets no line.

- **UI-5. One hanzi font, one Sheets design (2026-12-02).** Every hanzi in the app uses Source Han Serif CN (思源宋体, the
  宋体 of GB standards), self-hosted as `Hugo Song` with CJK ranges only (`scripts/copy-font.mjs` → `public/song/`), and
  it leads `--font`, `--font-display` and `--hanzi` (`--kai` is an alias). The Kai webfont is gone. Sheets has a single
  layout (status sections, swipe and long-press actions, answer fields only in Practice); no design switch. Settings ›
  Display sets the list hanzi size (S/M/L/XL, device only).
- **UI-6. One sans hanzi font, one visual system, Lucide icons (2026-12-03).** Supersedes UI-5's font sentence (its
  one-Sheets-design part stays). Hanzi use Noto Sans SC (= Source Han Sans SC, OFL-1.1) from
  `@fontsource-variable/noto-sans-sc`, one variable file for weights 400 and 500, self-hosted as `Hugo Sans` with CJK
  ranges only (`scripts/copy-font.mjs` → `public/hanzi/`); only `hanzi.css` is precached, chunks load on demand into cache
  `hanzi-font`, and the old `fonts` cache is deleted once at boot. Latin text keeps the system font. `--kai`, `.kai`,
  `@chinese-fonts/syst` and the dead `public/kai/` are gone. Tokens are additive (`--sp-*`, `--r-*`, `--hz-*`, `--icon*`;
  old radius names are aliases); one `.card-surface`, `.group-h`, large title and `.pill-tabs`. Icons: Lucide through
  `Icon` in `common.tsx` (same names; `filled` = heavier stroke). No data, sync or colour change.

## 2026-12-03 — The app is an HSK 3.0 trainer; the workbook is Hugo-only
Sheets shows 7 HSK tabs (1–6, 7–9; new words per level, syllabus order) from the CLEC Nov 2025 exam syllabus, built from
the pinned harukicoder/hsk30 extraction into `public/hsk/v1/` (hash and per-level counts checked; credit in NOTICE and
About). Workbook import, sync, Microsoft, the PC copy and Grammar sit behind the device-only `hz.wb` switch (on by itself
where his data exists; 7 taps on the About version row). One status per word: HSK rows share ids `v:hanzi|toneless` with
his notes. No Dexie or sync format change. HSK words get FSRS cards only once sent to reviews.
