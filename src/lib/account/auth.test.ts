// Account sign-in replies and the Apple/Google round trip (plan 2026-12-05-accounts D9), on fake.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { FakeLocation } from '../ms/fake';
import { hskFixture } from '../hsk/fixture';
import { FakeAccountServer, MemStorage } from './fake';

const START = `https://hugzgj9.github.io${import.meta.env.BASE_URL}`;
const ENV = { url: 'https://abcdefghijklmnopqrst.supabase.co', key: 'sb_publishable_test1234', apple: true };

let server: FakeAccountServer;
let loc: FakeLocation;

beforeEach(() => {
  server = new FakeAccountServer();
  loc = new FakeLocation(START + '#/sheets');
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', loc.history);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function device(storage = new MemStorage(), idb = new IDBFactory()) {
  vi.resetModules();
  Dexie.dependencies.indexedDB = idb;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  vi.stubGlobal('localStorage', storage);
  (await import('../hsk/load')).setHskDataForTests(hskFixture());
  const store = await import('../store');
  (await import('./config')).setAccountEnvForTests(ENV);
  const client = await import('./client');
  const conn = server.connect(storage);
  client.setConnectionForTests(conn, storage);
  const acct = await import('./index');
  await store.init();
  return { store, acct, storage, idb, conn };
}

describe('takeAccountReply', () => {
  it('takes a code with acct=1 out of the address bar and restores the saved route', async () => {
    const d = await device();
    d.storage.setItem('hz.acct.pending', JSON.stringify({ provider: 'google', route: '#/settings/account?delete=1', at: Date.now() }));
    loc.set(START + '?acct=1&code=abc123');
    expect(d.acct.takeAccountReply()).toEqual({ code: 'abc123' });
    expect(loc.href).toBe(START + '#/settings/account?delete=1');
    expect(d.storage.getItem('hz.acct.pending')).toBeNull();
    expect(d.acct.pendingSignIn()).toBeNull();
  });

  it('takes an error from the query or the hash', async () => {
    const d = await device();
    loc.set(START + '?acct=1&error=access_denied&error_description=User+cancelled');
    expect(d.acct.takeAccountReply()).toEqual({ error: 'access_denied', description: 'User cancelled' });
    expect(loc.href).toBe(START);
    loc.set(START + '?acct=1#error=server_error&error_description=Unable+to+exchange');
    expect(d.acct.takeAccountReply()).toEqual({ error: 'server_error', description: 'Unable to exchange' });
  });

  it('leaves Microsoft’s ?code&state and other addresses alone', async () => {
    const d = await device();
    loc.set(START + '?code=M.abc&state=nonce.x#/sheets');
    expect(d.acct.takeAccountReply()).toBeNull();
    expect(loc.href).toBe(START + '?code=M.abc&state=nonce.x#/sheets');
    loc.set(START + '#/sheets');
    expect(d.acct.takeAccountReply()).toBeNull();
    expect(loc.href).toBe(START + '#/sheets');
  });

  it('never restores a route that is not an app route', async () => {
    const d = await device();
    d.storage.setItem('hz.acct.pending', JSON.stringify({ provider: 'google', route: 'https://evil.example/', at: Date.now() }));
    loc.set(START + '?acct=1&code=abc');
    d.acct.takeAccountReply();
    expect(loc.href).toBe(START);
  });
});

describe('Apple and Google sign-in', () => {
  it('round trip: Google with the account chooser, back into the app signed in, route restored', async () => {
    const d = await device();
    loc.set(START + '#/settings/account');
    await d.acct.signInWith('google');
    expect(d.acct.pendingSignIn()).toMatchObject({ provider: 'google' });
    const away = new URL(loc.assigned.pop()!);
    expect(away.searchParams.get('prompt')).toBe('select_account');
    expect(away.searchParams.get('redirect_to')).toBe(START + '?acct=1');

    // The page loads again with the reply.
    loc.set(server.authorize(away.href, 'hugo@gmail.com'));
    const again = await device(d.storage, d.idb);
    const reply = again.acct.takeAccountReply();
    expect(reply?.code).toBeTruthy();
    expect(loc.href).toBe(START + '#/settings/account');
    await again.acct.startAccount(reply);
    await again.acct.accountSyncNow();
    expect(again.store.getState().account).toMatchObject({ state: 'in', email: 'hugo@gmail.com', provider: 'google', role: 'standard' });
  });

  it('a reply reaching a browser that did not start it (iPhone Safari) says to use the code', async () => {
    const d = await device();
    loc.set(START + '?acct=1&code=xyz');
    const reply = d.acct.takeAccountReply();
    await d.acct.startAccount(reply);
    expect(d.store.getState().account).toMatchObject({ state: 'guest', message: expect.stringMatching(/Home Screen app/) });
    expect(server.calls).toEqual([]);
  });

  it('a cancelled sign-in shows a short message and stays guest', async () => {
    const d = await device();
    loc.set(START + '?acct=1&error=access_denied');
    await d.acct.startAccount(d.acct.takeAccountReply());
    expect(d.store.getState().account).toMatchObject({ state: 'guest', message: 'Sign-in was cancelled.' });
  });

  it('Apple is offered only with APPLE_SIGNIN', async () => {
    const d = await device();
    expect(d.acct.appleEnabled()).toBe(true);
    (await import('./config')).setAccountEnvForTests({ ...ENV, apple: false });
    expect(d.acct.appleEnabled()).toBe(false);
  });
});

describe('email code', () => {
  it('a wrong code is AccountError code; the right one signs in', async () => {
    const d = await device();
    await expect(d.acct.sendEmailCode('not an email')).rejects.toMatchObject({ kind: 'code' });
    await d.acct.sendEmailCode('hugo@example.com');
    await expect(d.acct.verifyEmailCode('hugo@example.com', '12345')).rejects.toMatchObject({ kind: 'code' });
    await expect(d.acct.verifyEmailCode('hugo@example.com', '000001')).rejects.toMatchObject({ kind: 'code' });
    await d.acct.verifyEmailCode('hugo@example.com', server.lastCode('hugo@example.com'));
    expect(d.store.getState().account).toMatchObject({ state: 'in', provider: 'email' });
  });

  it('offline: AccountError offline', async () => {
    const d = await device();
    server.offline = true;
    await expect(d.acct.sendEmailCode('hugo@example.com')).rejects.toMatchObject({ kind: 'offline' });
  });
});

describe('admin', () => {
  it('two-step verification first, then the list and role changes', async () => {
    const d = await device();
    await d.acct.sendEmailCode('hugo@example.com');
    await d.acct.verifyEmailCode('hugo@example.com', server.lastCode('hugo@example.com'));
    await d.acct.accountSyncNow();
    server.user('hugo@example.com')!.role = 'admin';
    const other = await device();
    await other.acct.sendEmailCode('ana@example.com');
    await other.acct.verifyEmailCode('ana@example.com', server.lastCode('ana@example.com'));

    expect(await d.acct.mfaState()).toEqual({ aal: 'aal1' });
    await expect(d.acct.listUsers()).rejects.toMatchObject({ kind: 'denied' });
    const f = await d.acct.enrollTotp();
    expect(f.qr).toMatch(/^data:image\/svg\+xml/);
    await expect(d.acct.verifyTotp(f.factorId, '123456')).rejects.toMatchObject({ kind: 'code' });
    await d.acct.verifyTotp(f.factorId, '000 000');
    expect((await d.acct.mfaState()).aal).toBe('aal2');
    const users = await d.acct.listUsers();
    expect(users.map((u) => u.email).sort()).toEqual(['ana@example.com', 'hugo@example.com']);
    const ana = users.find((u) => u.email === 'ana@example.com')!;
    await d.acct.setUserRole(ana.user_id, 'premium');
    expect(server.user('ana@example.com')!.role).toBe('premium');
    expect(d.acct.isPremium({ state: 'in', role: 'admin' })).toBe(true);
    expect(d.acct.isPremium({ state: 'in', role: 'standard' })).toBe(false);
  });
});
