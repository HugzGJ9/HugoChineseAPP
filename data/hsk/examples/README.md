# Written HSK example sentences

Two example sentences per HSK word appear on the card back and at the top of the word panel. `scripts/build-hsk.mjs`
picks them from Tatoeba when a short, safe sentence exists. The rows in this folder fill the gaps. Plan:
`.claude/plans/2026-12-04-hsk-examples.md` (D3–D7).

- A word's written rows (at most 2) always count. Tatoeba fills the slots left. The app shows Tatoeba first, then
  written.
- So write only for ids in the gap list (`hsk-report/examples-gaps.tsv`, printed by data.yml). Two written rows replace
  bad Tatoeba picks. `skip.tsv` drops a single bad Tatoeba sentence.
- A bad row fails the build. Check before committing.

## Files
`<level>[-<part>].tsv`: `<level>` is 1…6 or `7-9`, `<part>` is `[a-z0-9]+` (split big levels into batches:
`7-9-a.tsv`, `7-9-b.tsv`). A file holds only ids of its level. An id has at most 2 rows across all files.

UTF-8, LF line ends, tab-separated. `#` lines and blank lines are ignored. The first other line is the header:

```tsv
id	zh	pinyin	en	fr
v:爱|ai	我爱我的家。	wǒ ài wǒ de jiā.	I love my family.	J'aime ma famille.
v:朋友|pengyou	他是我的好朋友。	tā shì wǒ de hǎo péngyou.	He is my good friend.	C'est mon bon ami.
v:朋友|pengyou	我有很多中国朋友。	wǒ yǒu hěn duō zhōngguó péngyou.	I have lots of Chinese friends.	J'ai beaucoup d'amis chinois.
v:喜欢|xihuan	你喜欢喝茶吗？	nǐ xǐhuan hē chá ma?	Do you like tea?	Tu aimes le thé ?
```

(`scripts/hsk/examples-data.test.mjs` checks these sample rows too.)

| Column | Content | Checked |
|---|---|---|
| `id` | HSK id copied from the gap list (`v:爱\|ai`, `v:只\|zhi~3`) | exists (an old id from `../aliases.tsv` is read as its new id, with a warning); of the file's level; at most 2 rows |
| `zh` | Simplified Han and only `，。！？、：；“”‘’（）《》…—·`. No digits, Latin letters or spaces. Ends with `。`, `！` or `？`, optionally followed by `”` or `’` | Han count within bounds; contains the word as a word; vocabulary of the word's level or lower; not the same `zh` twice for one id |
| `pinyin` | Whole sentence, lowercase, tone marks only. A word's syllables written together, words separated by spaces (`wǒ měitiān qī diǎn qǐchuáng.`). Apostrophe before a, o, e inside a word (`xī'ān`, `nǚ'ér`) and nowhere else (`rènao`, `xīnán`, `yǐnèi`, not `rè'nao`). 嗯 is `ǹg`. 一 and 不 with the tone they take (`yí gè`, `bú shì`). Neutral tone unmarked. ASCII punctuation `, . ! ? : ; " ( )` attached to the word before | only letters, marked vowels, ü, ń ň ǹ, space, apostrophe and that punctuation; no apostrophe before a consonant; exactly one syllable per Han character (a syllable inside a word never starts with a, o or e); the word read as its row says (exact, 一/不 sandhi or erhua; a tone where the row has a neutral tone fails) |
| `en` | Natural English, one line | not empty, ≤ 120 characters |
| `fr` | Natural French, one line | not empty, ≤ 140 characters |

**Length (Han characters)**, also at least the word length + 2:

| Word level | 1–2 | 3–4 | 5–6 | 7–9 |
|---|---|---|---|---|
| Han characters | 4–14 | 5–16 | 6–20 | 6–22 |

**Vocabulary.** The sentence is cut into HSK words (fewest pieces). Every piece must be of the word's level or lower: an
HSK word by the level of the row its pinyin matches, a single other character by the lowest HSK word that contains it.
So at level 1, 没 passes (in 没有), 王 fails, 小姐 fails (HSK 5), 还 read huán fails (HSK 3).

**Words of 1–2 characters** must stand as a word: 会 fails in 明天开会 (开会 is one word), passes in 我会说中文.

## `skip.tsv`
Header `t	reason`. Tatoeba sentence ids that are never picked (a wrong or odd sentence), one per line with a reason.

## Check
```
node scripts/hsk/check-examples.mjs [file.tsv …]
```
With no file it checks every `*.tsv` here and `skip.tsv`. It prints each problem as `file:line id: message`, then the
written coverage per level, and exits 1 on any problem. With pinyin-pro installed it also lists (at most 50) places
where pinyin-pro reads a row differently. These are hints: look again, fix only real mistakes.

## The loop (lead)
1. Get the gap list from the latest data.yml run:
   ```
   gh run view <run-id> -R hugzgj9/HugoChineseAPP --log | grep -P '^data\tHSK example gaps\t' \
     | sed -E 's/^[^\t]*\t[^\t]*\t[0-9TZ:.-]+ //' | grep -P '^(n\tlevel|\d+\t)' > /tmp/hsk-gaps.tsv
   ```
2. Level by level (1 → 7–9), write `need` rows per id into `<level>[-part].tsv`.
3. Run the checker on the file until it is clean, then skim its pinyin hints.
4. Commit. The next data.yml run gives the remaining gaps.
5. A batch is data only: `npm test` and the build, plus a spot check of 20 rows.

## Writing guidance
- Everyday, natural Mandarin, using the word in its HSK meaning and part of speech (the gap list's `pos` and `en`).
- When possible, the two sentences of a word show different uses.
- No names: use pronouns, family words, 老师, 朋友 instead. Numbers in hanzi.
- Translations natural, not word for word.
