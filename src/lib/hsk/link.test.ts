// Links between HSK rows and workbook words (plan 2026-12-02-hsk30-lists D6, WP2 step 2).
import { describe, expect, it } from 'vitest';
import type { Note } from '../types';
import { hskBase, linkHsk } from './link';
import { hskWords } from './load';
import { hskFixture } from './fixture';

const { notes, refs } = hskWords(hskFixture());
const link = (workbook: Note[], renames?: Record<string, string>) => linkHsk(notes, refs, workbook, renames);

/** A workbook vocab note: id from hanzi and the numbered reading, as an import would give it. */
function wb(hanzi: string, num: string, over: Partial<Note> = {}): Note {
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
    refs: [{ sheet: 'HSK四级', row: 2 }],
    order: 1,
    studied: false,
    examples: [],
    ...over,
  };
}

describe('hskBase', () => {
  it('drops the collision suffix', () => {
    expect(hskBase('v:只|zhi~3')).toBe('v:只|zhi');
    expect(hskBase('v:本|ben~3.2')).toBe('v:本|ben');
    expect(hskBase('v:爱|ai')).toBe('v:爱|ai');
  });
});

describe('linkHsk', () => {
  it('links nothing without workbook words', () => {
    expect(link([])).toEqual({ link: new Map(), aliases: {}, issues: [] });
  });

  it('exact id: links without an alias; a tone difference is a reading issue', () => {
    const r = link([wb('爱', 'ai4'), wb('学习', 'xue2xi2')]);
    expect(r.link.get('v:爱|ai')).toBe('v:爱|ai');
    expect(r.link.get('v:学习|xuexi')).toBe('v:学习|xuexi');
    expect(r.aliases).toEqual({});
    expect(r.issues).toEqual([]);
    const t = link([wb('爱', 'ai3')]);
    expect(t.link.get('v:爱|ai')).toBe('v:爱|ai');
    expect(t.issues).toEqual([{ n: 1, hanzi: '爱', kind: 'reading', yours: 'ai3', hsk: 'ài' }]);
  });

  it('只: his zhǐ links ~3, ~1 stays an HSK word; his zhì links nothing', () => {
    const r = link([wb('只', 'zhi3')]);
    expect(r.link.get('v:只|zhi~3')).toBe('v:只|zhi');
    expect(r.link.has('v:只|zhi~1')).toBe(false);
    expect(r.aliases).toEqual({ 'v:只|zhi~3': 'v:只|zhi' });
    expect(r.issues).toEqual([]);
    const z = link([wb('只', 'zhi4')]);
    expect(z.link.size).toBe(0);
    expect(z.issues).toEqual([{ n: 4, hanzi: '只', kind: 'unlinked-reading', yours: 'zhi4', hsk: 'zhī / zhǐ' }]);
  });

  it('本: both homographs link to his one word', () => {
    const r = link([wb('本', 'ben3')]);
    expect(r.link.get('v:本|ben~3.1')).toBe('v:本|ben');
    expect(r.link.get('v:本|ben~3.2')).toBe('v:本|ben');
    expect(r.aliases).toEqual({ 'v:本|ben~3.1': 'v:本|ben', 'v:本|ben~3.2': 'v:本|ben' });
  });

  it('rename: the workbook renames lead from the HSK id to his current word', () => {
    const r = link([wb('成功了', 'cheng2gong1le5')], { 'v:成功|chenggong': 'v:成功了|chenggongle' });
    expect(r.link.get('v:成功|chenggong')).toBe('v:成功了|chenggongle');
    expect(r.aliases['v:成功|chenggong']).toBe('v:成功了|chenggongle');
    // A group follows the renames too, by the tones.
    const g = link([wb('隻', 'zhi3')], { 'v:只|zhi': 'v:隻|zhi' });
    expect(g.link.get('v:只|zhi~3')).toBe('v:隻|zhi');
    expect(g.link.has('v:只|zhi~1')).toBe(false);
    // A current id is never redirected: the exact id wins.
    const e = link([wb('爱', 'ai4'), wb('爱心', 'ai4xin1')], { 'v:爱|ai': 'v:爱心|aixin' });
    expect(e.link.get('v:爱|ai')).toBe('v:爱|ai');
  });

  it('erhua only: yìdiǎn ↔ yìdiǎnr, with an erhua issue', () => {
    const r = link([wb('一点儿', 'yi4 dian3')]);
    expect(r.link.get('v:一点儿|yidianr')).toBe('v:一点儿|yidian');
    expect(r.aliases).toEqual({ 'v:一点儿|yidianr': 'v:一点儿|yidian' });
    expect(r.issues).toEqual([{ n: 5, hanzi: '一点儿', kind: 'erhua', yours: 'yi4 dian3', hsk: 'yìdiǎnr' }]);
  });

  it('alt form: 那 with alts 那儿; its alt reading must fit when given', () => {
    const r = link([wb('那', 'na4', { alts: ['那儿'] })]);
    expect(r.link.get('v:那儿|nar')).toBe('v:那|na');
    expect(link([wb('那', 'na4', { alts: ['那儿'], altPinyin: ['na4 r5'] })]).link.get('v:那儿|nar')).toBe('v:那|na');
    expect(link([wb('那', 'na4', { alts: ['那儿'], altPinyin: ['nei4'] })]).link.has('v:那儿|nar')).toBe(false);
  });

  it('exact match beats an alt form, a rename beats an alt form', () => {
    const r = link([wb('那', 'na4', { alts: ['那儿'] }), wb('那儿', 'na4 r5')]);
    expect(r.link.get('v:那儿|nar')).toBe('v:那儿|nar');
    const n = link([wb('那', 'na4', { alts: ['那儿'] }), wb('那里', 'na4li5')], { 'v:那儿|nar': 'v:那里|nali' });
    expect(n.link.get('v:那儿|nar')).toBe('v:那里|nali');
  });

  it('several candidates: no link, an ambiguous issue', () => {
    const r = link([wb('那', 'na4', { alts: ['那儿'] }), wb('哪', 'na3', { alts: ['那儿'] })]);
    expect(r.link.has('v:那儿|nar')).toBe(false);
    expect(r.issues).toEqual([{ n: 6, hanzi: '那儿', kind: 'ambiguous', hsk: 'nàr' }]);
  });

  it('only vocab notes link (measure words, synonyms, grammar stay apart)', () => {
    const r = link([
      wb('本', 'ben3', { id: 'm:本|ben', kind: 'measure' }),
      wb('爱', 'ai4', { id: 's:爱|ai', kind: 'synonym' }),
      wb('学习', 'xue2xi2', { id: 'g:学习', kind: 'grammar' }),
    ]);
    expect(r.link.size).toBe(0);
    expect(r.issues).toEqual([]);
  });

  it('a word his list has under another reading, not taken by any row, is reported', () => {
    const r = link([wb('爱戴', 'ai3dai4', { id: 'v:爱戴|aidai2' })]);
    expect(r.link.size).toBe(0);
    expect(r.issues).toEqual([{ n: 12, hanzi: '爱戴', kind: 'unlinked-reading', yours: 'ai3dai4', hsk: 'àidài' }]);
  });
});
