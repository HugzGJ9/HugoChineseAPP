// The workbook switch `hz.wb` (plan 2026-12-02-hsk30-lists D9, WP2 step 4).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';

class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}

let ls: MemStorage;
beforeEach(() => {
  ls = new MemStorage();
  vi.stubGlobal('localStorage', ls);
});
afterEach(() => vi.unstubAllGlobals());

/** Fresh modules on a fresh database. */
async function fresh() {
  vi.resetModules();
  Dexie.dependencies.indexedDB = new IDBFactory();
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  const features = await import('./features');
  const db = await import('./db');
  return { features, db };
}

describe('workbook switch', () => {
  it('an explicit value wins over the data', async () => {
    const { features, db } = await fresh();
    await db.kvSet('vocabMeta', { version: 1 });
    ls.setItem('hz.wb', 'false');
    expect(features.workbookPref()).toBe(false);
    expect(await features.resolveWorkbookSwitch()).toBe(false);
    ls.setItem('hz.wb', 'true');
    await db.db.kv.clear();
    expect(await features.resolveWorkbookSwitch()).toBe(true);
  });

  it('unset with a word list: on, and saved', async () => {
    const { features, db } = await fresh();
    await db.kvSet('vocabMeta', { version: 1 });
    expect(features.workbookPref()).toBeNull();
    expect(await features.resolveWorkbookSwitch()).toBe(true);
    expect(ls.getItem('hz.wb')).toBe('true');
  });

  it('unset with nothing: off, and not saved', async () => {
    const { features } = await fresh();
    expect(await features.resolveWorkbookSwitch()).toBe(false);
    expect(ls.getItem('hz.wb')).toBeNull();
  });

  it('a sync link, OneDrive as target or a Microsoft sign-in turn it on', async () => {
    for (const [k, v] of [
      ['syncLink', { repo: 'x/y' }],
      ['syncTarget', 'onedrive'],
      ['msAuth', { account: 'a' }],
    ] as const) {
      ls.clear();
      const { features, db } = await fresh();
      await db.kvSet(k, v);
      expect(await features.resolveWorkbookSwitch(), k).toBe(true);
    }
    // GitHub as target needs its link: a leftover target alone is nothing.
    ls.clear();
    const { features, db } = await fresh();
    await db.kvSet('syncTarget', 'github');
    expect(await features.resolveWorkbookSwitch()).toBe(false);
  });

  it('reads the same sync-target key as sync.ts', async () => {
    const { features } = await fresh();
    const sync = await import('./sync');
    expect(features.TARGET_KEY).toBe(sync.SYNC_TARGET_KEY);
  });

  it('setWorkbookSwitch saves and reloads unless told not to', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    const { features } = await fresh();
    features.setWorkbookSwitch(true, { reload: false });
    expect(ls.getItem('hz.wb')).toBe('true');
    expect(reload).not.toHaveBeenCalled();
    features.setWorkbookSwitch(false);
    expect(features.workbookPref()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is never shared, backed up or written by sync or a restore', async () => {
    const { features, db } = await fresh();
    features.setWorkbookSwitch(true, { reload: false });
    db.setPref('lang', 'fr');
    expect(db.collectPrefs('shared')).not.toHaveProperty('wb');
    expect(db.collectPrefs('backup')).not.toHaveProperty('wb');
    expect(db.collectPrefs('backup')).toHaveProperty('lang');
    expect(db.writePrefsSilently({ wb: false })).toBe(0);
    expect(features.workbookPref()).toBe(true);
  });

  it('"Clear this device" removes it', async () => {
    vi.stubGlobal('location', { reload: vi.fn() });
    const { features } = await fresh();
    const store = await import('./store');
    await store.init();
    features.setWorkbookSwitch(true, { reload: false });
    await store.wipeAll();
    expect(ls.getItem('hz.wb')).toBeNull();
    expect(features.workbookPref()).toBeNull();
  });
});
