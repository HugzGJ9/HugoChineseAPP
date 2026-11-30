// "Similar words" (plan 2026-11-27 D3, D4; v3 2026-11-29; written list 2026-11-30): near-synonyms only, no sentences,
// max 6. Sources, first match per word wins: his own groups (Note.group / Note.set: words he numbered together in Excel),
// then the written near-synonyms of the headword (data/similar via wordDef().s: each line says how it differs from the
// headword). Only words without a written definition (outside HSK 4–5) fall back to dictionary words whose first senses
// share meaning words with the headword, on their best-matching reading, and only when the overlap is strong.
import { useEffect, useState } from 'react';
import { useApp, type Lang } from '../../lib/store';
import { lookupWord, similarWords, type DictSense } from '../../lib/lexicon';
import { isSpoken, registerTag } from '../../lib/register';
import { meaningOverlap, usagePatterns } from '../../lib/usage';
import { shortDef } from '../../lib/shortdef';
import { defText, nearWords, wordDef } from '../../lib/defs';
import { numberedToMarked } from '../../lib/pinyin';
import { words as meaningWords } from '../../lib/register';
import type { Note } from '../../lib/types';
import { Icon, Pinyin } from '../common';
import { useWordNav, type WordEntry } from './nav';
import { useVocab } from './vocab';

const MAX = 6;

interface Line { text: string; tag?: 'EN' | 'FR'; use?: boolean }
interface Item { word: string; pinyin: string; entry: WordEntry; spoken: boolean; written: boolean; lines: Line[]; uses?: string[]; dict?: boolean }

const primary = (list: DictSense[]) => {
  const m = list.filter((d) => d.match !== 'other');
  return m.length ? m : list;
};

/** His meaning in the app language, with a tag when it falls back to the other language. */
function mean(n: Note, lang: Lang): Line {
  if (lang === 'fr') {
    const f = n.fr ?? n.frAuto;
    if (f) return { text: f };
    return n.en ? { text: n.en, tag: 'EN' } : { text: '' };
  }
  return { text: n.en };
}

function ownItem(n: Note, lang: Lang): Item {
  const lines: Line[] = [mean(n, lang)];
  if (n.kind === 'synonym' && n.extra) {
    const more = [n.extra.tone && `Tone: ${n.extra.tone}`, n.extra.tip && `Tip: ${n.extra.tip}`].filter(Boolean) as string[];
    if (more.length) lines.push({ text: more.join(' · ') });
  }
  return { word: n.hanzi, pinyin: n.pinyin, entry: { t: 'note', note: n }, spoken: isSpoken(n), written: registerTag(n) !== undefined, lines: lines.filter((l) => l.text) };
}

/** A near-synonym's short definition: his meaning, else the written definition, else the dictionary on that reading. */
async function nearDef(word: string, pinyinNum: string, mine: Note | undefined, lang: Lang): Promise<Line[]> {
  if (mine) {
    const m = mean(mine, lang);
    if (m.text) return [m];
  }
  const wd = await wordDef(word).catch(() => null);
  if (wd) {
    const t = defText(wd, lang);
    return [{ text: t.def, tag: t.tag }];
  }
  const l = await lookupWord(word, pinyinNum).catch(() => null);
  if (!l || !l.ok) return [];
  const fr = lang === 'fr' ? primary(l.info.fr)[0] : undefined;
  const d = fr ?? primary(l.info.en)[0];
  const text = d ? shortDef(d.senses) : '';
  return text ? [{ text, tag: lang === 'fr' && !fr ? 'EN' : undefined }] : [];
}

export function SimilarWords({ note }: { note: Note }) {
  const lang = useApp((s) => s.lang);
  const notes = useApp((s) => s.notes);
  const vocab = useVocab();
  const nav = useWordNav();
  const [list, setList] = useState<Item[] | null>(null);

  useEffect(() => {
    let live = true;
    setList(null);
    (async () => {
      const out: Item[] = [];
      const has = (w: string) => w === note.hanzi || note.alts.includes(w) || out.some((o) => o.word === w);
      const room = () => out.length < MAX;
      const useFr = lang === 'fr';
      const headDef = await wordDef(note.hanzi);
      const written = nearWords(headDef, lang);
      // (a) his own groups: his meaning, then how it differs from the headword (written) or how it is used
      if (note.group || note.set) {
        for (const n of notes) {
          if (!room()) break;
          if (n.id === note.id || n.kind === 'grammar' || has(n.hanzi)) continue;
          if ((note.group && n.group === note.group) || (note.set && n.set === note.set)) {
            const item = ownItem(n, lang);
            const l = await lookupWord(n.hanzi, n.pinyinNum, n.alts).catch(() => null);
            if (l && l.ok) item.uses = usagePatterns(l.info.word, l.info.examples.map((e) => e.zh));
            const diff = written.find((x) => x.word === n.hanzi);
            const wd = diff ? null : await wordDef(n.hanzi);
            if (diff) item.lines.push({ text: diff.text, use: true });
            else if (wd) {
              const t = defText(wd, lang);
              if (t.use) item.lines.push({ text: t.use, tag: t.tag, use: true });
            }
            out.push(item);
          }
        }
      }
      // (b) written near-synonyms: the difference line only (no sentences)
      for (const x of written) {
        if (!room()) break;
        if (has(x.word)) continue;
        const id = vocab.index.forms.get(x.word);
        const mine = id ? vocab.byId.get(id) : undefined;
        out.push({
          word: x.word,
          pinyin: numberedToMarked(x.pinyinNum.split(' ')),
          entry: mine ? { t: 'note', note: mine } : { t: 'word', word: x.word, pinyinNum: x.pinyinNum },
          spoken: isSpoken(mine),
          written: registerTag(mine) !== undefined,
          lines: [...(await nearDef(x.word, x.pinyinNum, mine, lang)), { text: x.text, use: true }],
        });
      }
      // (c) words without a written definition only: dictionary words with almost the same meaning, closest first
      if (room() && !headDef) {
        const r = await similarWords(note.hanzi).catch(() => null);
        if (r && r.ok && r.words.some((w) => !has(w))) {
          const head = await lookupWord(note.hanzi, note.pinyinNum, note.alts).catch(() => null);
          const headSenses = head && head.ok ? primary(head.info.en).flatMap((d) => d.senses) : [];
          // strong overlap only: 2 shared meaning words, or all of a one-word first sense ("cat")
          const need = Math.min(2, Math.max(1, headSenses[0] ? meaningWords(headSenses[0]).size : 1));
          const found: { item: Item; score: number }[] = [];
          for (const w of r.words) {
            if (has(w)) continue;
            const l = await lookupWord(w).catch(() => null);
            if (!l || !l.ok) continue;
            // the reading that shares the meaning (使得 shǐdé "to cause", not shǐde "usable")
            let en: DictSense | undefined;
            let score = 0;
            for (const x of l.info.en) {
              const sc = meaningOverlap(headSenses, x.senses);
              if (sc > score) [en, score] = [x, sc];
            }
            if (!en || score < need) continue;
            const frSame = l.info.fr.find((x) => x.pinyinNum === en!.pinyinNum);
            const fr = useFr && !!frSame;
            const d = fr ? frSame! : en;
            if (!d) continue;
            const all = [...l.info.en, ...l.info.fr].flatMap((x) => x.senses);
            const id = vocab.index.forms.get(w);
            const mine = id ? vocab.byId.get(id) : undefined;
            const wd = await wordDef(w);
            const t = wd ? defText(wd, lang) : null;
            const def = t ? t.def : shortDef(d.senses);
            const defTag = t ? t.tag : useFr && !fr ? 'EN' : undefined;
            found.push({
              score,
              item: {
                word: w,
                pinyin: d.pinyin,
                entry: mine ? { t: 'note', note: mine } : { t: 'word', word: w, pinyinNum: d.pinyinNum },
                spoken: isSpoken(mine, all),
                written: registerTag(mine, d.senses) !== undefined,
                lines: [...(def ? [{ text: def, tag: defTag }] : []), ...(t?.use ? [{ text: t.use, tag: t.tag, use: true }] : [])],
                uses: usagePatterns(l.info.word, l.info.examples.map((e) => e.zh)),
                dict: true,
              },
            });
          }
          found.sort((a, b) => b.score - a.score);
          for (const f of found) if (room()) out.push(f.item);
        }
      }
      return out;
    })().then((v) => live && setList(v), () => live && setList([]));
    return () => {
      live = false;
    };
  }, [note.id, note.pinyinNum, lang, notes, vocab]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list || list.length === 0) return null;
  return (
    <section className="wx-sec" aria-label="Similar words">
      <h3 className="wx-h">Similar words</h3>
      <ul className="wx-card wx-cf-list">
        {list.map((s) => (
          <li key={s.word} className="wx-row wx-cf">
            <div className="wx-cf-head">
              <button type="button" className="wx-cf-word zh" lang="zh-CN" disabled={!nav} onClick={() => nav?.open(s.entry)}>
                {s.word}
              </button>
              {s.pinyin && <Pinyin text={s.pinyin} className="wx-cf-py" />}
              {s.spoken && (
                <span className="wx-crown" role="img" aria-label="Colloquial (口语)">
                  <Icon name="crown" />
                </span>
              )}
              {!s.spoken && s.written && <span className="tag wx-reg">书面</span>}
            </div>
            {s.lines.map((l, i) => (
              <p key={i} className={l.use ? 'wx-cf-use wx-use' : 'wx-cf-use'} lang={l.tag ? l.tag.toLowerCase() : lang}>{l.tag && <span className="tag">{l.tag}</span>} {l.text}</p>
            ))}
            {s.uses && s.uses.length > 0 && <UsedAs uses={s.uses} />}
          </li>
        ))}
      </ul>
      {list.some((s) => s.dict) && <p className="wx-foot">From the dictionary.</p>}
    </section>
  );
}

/** "Used as 什么类型 · 种类很多": the word's common neighbours in its example sentences. */
export function UsedAs({ uses }: { uses: string[] }) {
  return (
    <p className="wx-uses">
      <span className="wx-label">Used as</span> <span className="zh" lang="zh-CN">{uses.join(' · ')}</span>
    </p>
  );
}
