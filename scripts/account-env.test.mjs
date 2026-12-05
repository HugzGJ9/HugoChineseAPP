import { describe, expect, it } from 'vitest';
import { accountOrigin } from './account-env.mjs';

const URL = 'https://abcdefghijklmnopqrst.supabase.co';
const KEY = 'sb_publishable_test1234';

describe('accountOrigin', () => {
  it('returns empty when nothing is set', () => {
    expect(accountOrigin()).toBe('');
    expect(accountOrigin('', '')).toBe('');
  });
  it('returns the origin for a valid pair', () => {
    expect(accountOrigin(URL, KEY)).toBe(URL);
    expect(accountOrigin(URL + '/', KEY)).toBe(URL);
  });
  it('throws when only one is set', () => {
    expect(() => accountOrigin(URL, '')).toThrow();
    expect(() => accountOrigin('', KEY)).toThrow();
  });
  it('throws on a bad host', () => {
    expect(() => accountOrigin('https://example.com', KEY)).toThrow();
    expect(() => accountOrigin('https://short.supabase.co', KEY)).toThrow();
    expect(() => accountOrigin('http://abcdefghijklmnopqrst.supabase.co', KEY)).toThrow();
  });
  it('throws on a secret or unknown key', () => {
    expect(() => accountOrigin(URL, 'sb_secret_abcdefgh')).toThrow(/secret/);
    expect(() => accountOrigin(URL, 'eyJhbGciOi')).toThrow();
  });
});
