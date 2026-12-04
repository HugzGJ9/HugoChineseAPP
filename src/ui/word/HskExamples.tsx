// The two example sentences of an HSK word (plan 2026-12-04-hsk-examples, D9): on top of the word panel and on the card back.
// Files are read by src/lib/hsk/examples.ts; nothing is stored. [] while loading, when none, or when examples are off.
import { useEffect, useState } from 'react';
import type { Note } from '../../lib/types';
import type { HskExample, HskRef } from '../../lib/hsk/types';
import { useApp, type Lang } from '../../lib/store';
import { loadHskExamples, peekHskExamples } from '../../lib/hsk/examples';
import { WordNavHost, useWordNav } from './nav';
import { ZhBlock } from './ZhLine';
import './word.css';

const NONE: HskExample[] = [];

export function useHskExamples(note: Note | null, ref: HskRef | undefined): HskExample[] {
  const id = note?.id;
  const level = ref?.level;
  const k = ref?.k;
  const [list, setList] = useState<HskExample[]>(() => (id && level && k ? peekHskExamples(id, { level, k }) ?? NONE : NONE));
  useEffect(() => {
    if (!id || !level || !k) {
      setList(NONE);
      return;
    }
    let live = true;
    const r = { level, k };
    setList(peekHskExamples(id, r) ?? NONE);
    loadHskExamples(id, r).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [id, level, k]);
  return list;
}

export function HskExampleList({ list, lang, head }: { list: HskExample[]; lang: Lang; head?: string[] }) {
  return (
    <ul className="wx-card wx-ex hx">
      {list.map((ex, i) => (
        <li key={ex.t ?? `${i}${ex.zh}`} className="wx-row">
          <ZhBlock zh={ex.zh} pinyin={ex.py} tr={lang === 'fr' ? ex.fr : ex.en} trLang={lang} head={head} />
        </li>
      ))}
    </ul>
  );
}

const HAN_ONLY = /^\p{Script=Han}+$/u;

/** Card back: HSK-only words. Brings its own WordNavHost when the card has none, so a tapped word opens its sheet. */
export function CardExamples({ note }: { note: Note }) {
  const nav = useWordNav();
  if (!nav) {
    return (
      <WordNavHost>
        <CardExamplesBody note={note} />
      </WordNavHost>
    );
  }
  return <CardExamplesBody note={note} />;
}

function CardExamplesBody({ note }: { note: Note }) {
  const lang = useApp((s) => s.lang);
  const refs = useApp((s) => s.hsk?.byNote.get(note.id));
  const list = useHskExamples(note, refs?.[0]);
  if (!list.length) return null;
  const head = [note.hanzi, ...note.alts].filter((f) => HAN_ONLY.test(f));
  return (
    <section className="hx-back" aria-label="Examples">
      <h3 className="hx-h">Examples</h3>
      <HskExampleList list={list} lang={lang} head={head} />
    </section>
  );
}
