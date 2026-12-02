// Parts of speech of the HSK syllabus (plan 2026-12-02-hsk30-lists WP2 step 8), as printed: 动、（名） = a verb, also used
// as a noun. Shown in English or French; brackets are kept; an unknown part is shown as printed.

const POS: Record<string, { en: string; fr: string }> = {
  动: { en: 'verb', fr: 'verbe' },
  名: { en: 'noun', fr: 'nom' },
  形: { en: 'adjective', fr: 'adjectif' },
  副: { en: 'adverb', fr: 'adverbe' },
  量: { en: 'measure word', fr: 'classificateur' },
  连: { en: 'conjunction', fr: 'conjonction' },
  代: { en: 'pronoun', fr: 'pronom' },
  介: { en: 'preposition', fr: 'préposition' },
  助: { en: 'particle', fr: 'particule' },
  数: { en: 'numeral', fr: 'numéral' },
  后缀: { en: 'suffix', fr: 'suffixe' },
  数量: { en: 'numeral + measure word', fr: 'numéral + classificateur' },
  叹: { en: 'interjection', fr: 'interjection' },
  前缀: { en: 'prefix', fr: 'préfixe' },
  拟声: { en: 'onomatopoeia', fr: 'onomatopée' },
};

/** '动、（名）' → 'verb, (noun)' (or 'verbe, (nom)'). */
export function posLabel(pos: string, lang: 'en' | 'fr'): string {
  return pos
    .split(/([（）()、，,])/)
    .map((t) => {
      if (t === '（' || t === '(') return '(';
      if (t === '）' || t === ')') return ')';
      if (t === '、' || t === '，' || t === ',') return ', ';
      const k = t.trim();
      return POS[k]?.[lang] ?? t;
    })
    .join('');
}
