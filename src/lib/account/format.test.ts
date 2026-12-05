import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '../db';
import { encodeEvents, encodeMarks, MarksTooNewError } from '../sync';
import { buildBook } from '../hsk/book';
import { hskFixture } from '../hsk/fixture';
import type { ReviewEvent, StatusMark } from '../types';
import { dataError } from './backend';
import { authError } from './client';
import { filterEvents, filterMarks, fromAccountSettings, fromBody, publicWordIds, sig, toAccountSettings, toBody } from './format';

const T0 = new Date(2026, 10, 2, 10).getTime();
const ev = (id: string, card: string, t = T0): ReviewEvent => ({ id, card, r: 3, t, d: 1200, m: 'reveal', dev: 'iphone-1', mo: '2026-11' });
const mk = (id: string, note: string, a = 'st:studying', t = T0): StatusMark => ({ id, note, a: a as StatusMark['a'], t, dev: 'iphone-1', mo: '2026-11' });

describe('public HSK ids (D3)', () => {
  const book = buildBook(hskFixture(undefined, { 'v:旧|old': 'v:爱|ai' }), [])!;

  it('holds every HSK id and every alias key, nothing else', () => {
    const ids = publicWordIds(book);
    expect(ids.has('v:爱|ai')).toBe(true);
    expect(ids.has('v:只|zhi~3')).toBe(true);
    expect(ids.has('v:爱戴|aidai')).toBe(true);
    expect(ids.has('v:旧|old')).toBe(true);
    expect(ids.has('v:词1|ci1')).toBe(false);
  });

  it('keeps only events and marks of those ids', () => {
    const ids = publicWordIds(book);
    const events = [ev('e1', 'v:爱|ai#recog'), ev('e2', 'v:词1|ci1#recog'), ev('e3', 'g:把|ba#cloze'), ev('e4', 'v:只|zhi~3#listen')];
    expect(filterEvents(events, ids).map((e) => e.id)).toEqual(['e1', 'e4']);
    const marks = [mk('m1', 'v:爱|ai'), mk('m2', 'm:个|ge'), mk('m3', 's:看|kan'), mk('m4', 'v:爱|ai', 'flag:wrong')];
    expect(filterMarks(marks, ids).map((m) => m.id)).toEqual(['m1', 'm4']);
  });
});

describe('bodies are the sync files (D2)', () => {
  it('a body is exactly what encodeEvents / encodeMarks write, and reads back the same', () => {
    const events = [ev('e2', 'v:爱|ai#recog', T0 + 5), ev('e1', 'v:学习|xuexi#recog', T0)];
    const body = toBody('events', 'iphone-1', '2026-11', events);
    expect(body).toEqual(JSON.parse(encodeEvents('iphone-1', '2026-11', events)));
    const back = fromBody('events', body, 'iphone-1');
    expect(back.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(back[0]).toMatchObject({ card: 'v:学习|xuexi#recog', r: 3, d: 1200, m: 'reveal', dev: 'iphone-1' });

    const marks = [mk('m1', 'v:爱|ai', 'st:mastered'), mk('m2', 'v:爱|ai', 'zz:later-kind', T0 + 1)];
    const mb = toBody('marks', 'iphone-1', '2026-11', marks);
    expect(mb).toEqual(JSON.parse(encodeMarks('iphone-1', '2026-11', marks)));
    // An unknown mark kind is kept.
    expect(fromBody('marks', mb, 'iphone-1').map((m) => m.a)).toEqual(['st:mastered', 'zz:later-kind']);
  });

  it('refuses a body of another device, a malformed row, and marks of a newer format', () => {
    const body = toBody('events', 'iphone-1', '2026-11', [ev('e1', 'v:爱|ai#recog')]);
    expect(() => fromBody('events', body, 'windows-2')).toThrow(/another device/);
    const bad = { ...body, events: [['e1', 'v:爱|ai#recog', 9, T0]] };
    expect(() => fromBody('events', bad, 'iphone-1')).toThrow(/malformed/);
    const newer = { ...toBody('marks', 'iphone-1', '2026-11', []), v: 2 };
    expect(() => fromBody('marks', newer, 'iphone-1')).toThrow(MarksTooNewError);
  });
});

describe('account settings (D3)', () => {
  const s: Settings = {
    ...DEFAULT_SETTINGS,
    newVocab: 7,
    retention: 0.85,
    listen: true,
    fileName: 'Hugo_chinese_vocab.xlsx',
    updatedAt: T0,
    prefs: { lang: 'fr', acceptBoth: true, 'qm.tag': 'HSK四级', 'qm.preset': 'x' },
  };

  it('carry the engine fields and lang/acceptBoth, never fileName or qm.*', () => {
    const b = toAccountSettings(s);
    expect(b).toEqual({ v: 1, updatedAt: T0, newVocab: 7, newOther: 2, maxReviews: 150, retention: 0.85, spreadDays: 60, recall: true, listen: true, prefs: { lang: 'fr', acceptBoth: true } });
    expect(JSON.stringify(b)).not.toMatch(/fileName|qm\.|xlsx|四级/);
  });

  it('come back as a patch: valid fields only, shared prefs merged over the current ones', () => {
    const cur: Settings = { ...DEFAULT_SETTINGS, prefs: { lang: 'en', 'qm.tag': 'mine' } };
    const p = fromAccountSettings({ v: 1, updatedAt: T0, newVocab: 4, retention: 3, recall: 'yes', prefs: { lang: 'fr', other: 1 }, fileName: 'x' }, cur)!;
    expect(p).toEqual({ updatedAt: T0, newVocab: 4, prefs: { lang: 'fr', 'qm.tag': 'mine' } });
    expect(fromAccountSettings({ v: 2, updatedAt: T0 }, cur)).toBeNull();
    expect(fromAccountSettings({ v: 1 }, cur)).toBeNull();
    expect(fromAccountSettings(null, cur)).toBeNull();
  });
});

describe('signature', () => {
  it('is stable and tells bodies apart', () => {
    const a = JSON.stringify(toBody('events', 'd', '2026-11', [ev('e1', 'v:爱|ai#recog')]));
    const b = JSON.stringify(toBody('events', 'd', '2026-11', [ev('e2', 'v:爱|ai#recog')]));
    expect(sig(a)).toBe(sig(a));
    expect(sig(a)).not.toBe(sig(b));
    expect(sig('')).not.toBe(sig(' '));
  });
});

describe('errors', () => {
  it('maps Data API replies to AccountError kinds', () => {
    expect(dataError(0, '', 'FetchError: Failed to fetch').kind).toBe('offline');
    expect(dataError(503, '', 'Service Unavailable').kind).toBe('unavailable');
    expect(dataError(540, '', 'Project paused').kind).toBe('unavailable');
    expect(dataError(401, 'PGRST301', 'JWT expired').kind).toBe('auth');
    expect(dataError(403, '42501', 'permission denied for table progress').kind).toBe('denied');
    expect(dataError(400, '42501', 'reauth').kind).toBe('reauth');
    expect(dataError(400, '54000', 'account storage full').kind).toBe('quota');
    expect(dataError(400, '23514', 'check constraint').kind).toBe('denied');
  });

  it('maps auth errors to AccountError kinds', () => {
    expect(authError({ name: 'AuthRetryableFetchError', status: 0 }).kind).toBe('offline');
    expect(authError({ name: 'AuthApiError', status: 429, code: 'over_email_send_rate_limit' }).kind).toBe('quota');
    expect(authError({ name: 'AuthApiError', status: 403, code: 'otp_expired' }, 'code').kind).toBe('code');
    expect(authError({ name: 'AuthApiError', status: 400, code: 'email_provider_disabled' }).kind).toBe('unavailable');
    expect(authError({ name: 'AuthApiError', status: 500, code: 'unexpected_failure' }).kind).toBe('unavailable');
  });
});
