// Test helper (not shipped: only tests import it): an in-memory account backend with the semantics of
// supabase/migrations/20261205000000_accounts.sql (per-user isolation, device claims, insert-only fill, newest-wins
// settings, server-set revs) and a fake auth (email codes, OAuth codes, sessions in each device's storage). `offline`
// makes every call fail like a network error.
import { AccountError, type AccountBackend } from './backend';
import { AUTH_KEY, type AccountAuth, type AuthUser, type Connection } from './client';
import type { AccountSettingsBody, ProgressKind, ProgressRow, Role } from './types';

interface FakeUser {
  id: string;
  email: string;
  provider: string;
  role: Role;
  created: number;
  devices: Map<string, { claim: string; app: string }>;
  progress: Map<string, ProgressRow>;
  settings: { rev: number; body: AccountSettingsBody } | null;
}

interface FakeSession {
  userId: string;
  /** When the user last signed in (amr). */
  at: number;
  aal: 'aal1' | 'aal2';
}

export class FakeAccountServer {
  users = new Map<string, FakeUser>();
  sessions = new Map<string, FakeSession>();
  codes = new Map<string, string>();
  oauth = new Map<string, { email: string; provider: string }>();
  offline = false;
  /** Every data call, as `name` or `name:arg` (pushes: `push:<kind>/<device>/<month>`). */
  calls: string[] = [];
  private rev = 0;
  private n = 0;

  user(email: string): FakeUser | undefined {
    for (const u of this.users.values()) if (u.email === email) return u;
    return undefined;
  }

  private userFor(email: string, provider: string): FakeUser {
    let u = this.user(email);
    if (!u) {
      u = { id: `u${++this.n}-${email.replace(/\W/g, '')}`, email, provider, role: 'standard', created: Date.now(), devices: new Map(), progress: new Map(), settings: null };
      this.users.set(u.id, u);
    }
    return u;
  }

  /** The rows of one user, `kind/device/month` → body. */
  rows(email: string): Map<string, ProgressRow> {
    return this.user(email)?.progress ?? new Map();
  }

  /** Store a row as if another install had pushed it (the user is created when new). Returns its rev. */
  seed(email: string, kind: ProgressKind, device: string, month: string, body: ProgressRow['body']): number {
    const u = this.userFor(email, 'email');
    const rev = ++this.rev;
    const n = ((body as unknown as Record<string, unknown[]>)[kind] ?? []).length;
    u.progress.set(`${kind}/${device}/${month}`, { device, kind, month, rev, body: structuredClone(body), n, updated_at: new Date().toISOString() });
    return rev;
  }

  lastCode(email: string): string {
    return this.codes.get(email) ?? '';
  }

  /** The provider's page sends the browser back: `redirect_to` + `&code=…` (as Supabase does after Google/Apple). */
  authorize(url: string, email: string): string {
    const u = new URL(url);
    const code = `oc${++this.n}`;
    this.oauth.set(code, { email, provider: u.searchParams.get('provider') ?? 'google' });
    return `${u.searchParams.get('redirect_to')}&code=${code}`;
  }

  /** Revoke every session of a user (refresh token reuse, account deleted elsewhere). */
  revoke(email: string): void {
    const u = this.user(email);
    for (const [t, s] of this.sessions) if (s.userId === u?.id) this.sessions.delete(t);
  }

  private newSession(storage: Storage, u: FakeUser): AuthUser {
    const token = `t${++this.n}`;
    this.sessions.set(token, { userId: u.id, at: Date.now(), aal: 'aal1' });
    storage.setItem(AUTH_KEY, JSON.stringify({ token }));
    return { id: u.id, email: u.email, provider: u.provider };
  }

  /** Auth and data calls of one device (its storage holds the session). */
  connect(storage: Storage): Connection & { expire(): void } {
    const listeners: (() => void)[] = [];
    const emit = () => {
      for (const l of listeners) setTimeout(l, 0);
    };
    const token = (): string | null => {
      try {
        return (JSON.parse(storage.getItem(AUTH_KEY) ?? 'null') as { token?: string } | null)?.token ?? null;
      } catch {
        return null;
      }
    };
    const session = (): { s: FakeSession; u: FakeUser } | null => {
      const t = token();
      const s = t ? this.sessions.get(t) : undefined;
      const u = s ? this.users.get(s.userId) : undefined;
      return s && u ? { s, u } : null;
    };
    const net = () => {
      if (this.offline) throw new AccountError('offline');
    };
    const need = (name: string) => {
      net();
      this.calls.push(name);
      const x = session();
      if (!x) throw new AccountError('auth');
      return x;
    };
    const server = this;

    const auth: AccountAuth = {
      async user() {
        if (!token()) return null;
        const x = session();
        if (!x) {
          // The library finds the session refused at its next refresh: it is removed and SIGNED_OUT is emitted.
          net();
          storage.removeItem(AUTH_KEY);
          emit();
          return null;
        }
        return { id: x.u.id, email: x.u.email, provider: x.u.provider };
      },
      async exchange(code) {
        net();
        const o = server.oauth.get(code);
        if (!o || !storage.getItem(`${AUTH_KEY}-code-verifier`)) throw new AccountError('code');
        server.oauth.delete(code);
        storage.removeItem(`${AUTH_KEY}-code-verifier`);
        return server.newSession(storage, server.userFor(o.email, o.provider));
      },
      async oauthUrl(provider, redirectTo, query) {
        net();
        storage.setItem(`${AUTH_KEY}-code-verifier`, 'v');
        const q = new URLSearchParams({ provider, redirect_to: redirectTo, ...(query ?? {}) });
        return `https://fake.supabase.co/auth/v1/authorize?${q}`;
      },
      async sendOtp(email) {
        net();
        server.codes.set(email, String(100000 + Math.floor(Math.random() * 900000)));
      },
      async verifyOtp(email, code) {
        net();
        if (!code || server.codes.get(email) !== code) throw new AccountError('code');
        server.codes.delete(email);
        return server.newSession(storage, server.userFor(email, 'email'));
      },
      async signOutLocal() {
        const t = token();
        if (t && !server.offline) server.sessions.delete(t);
        if (t) {
          storage.removeItem(AUTH_KEY);
          emit();
        }
      },
      onSignedOut(cb) {
        listeners.push(cb);
      },
      async aal() {
        return need('aal').s.aal;
      },
      async factors() {
        need('factors');
        return [];
      },
      async enrollTotp() {
        need('enroll');
        return { factorId: 'f1', qr: 'data:image/svg+xml;utf-8,<svg/>', secret: 'SECRET' };
      },
      async unenroll() {
        need('unenroll');
      },
      async challengeAndVerify(_factorId, code) {
        const { s } = need('verify');
        if (code !== '000000') throw new AccountError('code');
        s.aal = 'aal2';
      },
    };

    const backend: AccountBackend = {
      async touch(device, claim) {
        const { u } = need('touch');
        const d = u.devices.get(device);
        if (!d) {
          if (u.devices.size >= 50) throw new AccountError('quota');
          u.devices.set(device, { claim, app: 'test' });
          return { role: u.role, device: 'ok' };
        }
        return { role: u.role, device: d.claim === claim ? 'ok' : 'taken' };
      },
      async listProgress() {
        const { u } = need('list');
        return [...u.progress.values()].map(({ device, kind, month, rev }) => ({ device, kind, month, rev }));
      },
      async readProgress(revs) {
        const { u } = need('read');
        const want = new Set(revs);
        return [...u.progress.values()].filter((r) => want.has(r.rev)).map((r) => structuredClone(r));
      },
      async pushProgress(kind: ProgressKind, device, month, body, claim) {
        const { u } = need(`push:${kind}/${device}/${month}`);
        const b = body as unknown as Record<string, unknown>;
        if (b.device !== device || b.month !== month || !Array.isArray(b[kind])) throw new AccountError('denied');
        const key = `${kind}/${device}/${month}`;
        const mine = u.devices.get(device)?.claim === claim;
        if (!mine && u.progress.has(key)) return { rev: null, written: false };
        const rev = ++server.rev;
        u.progress.set(key, { device, kind, month, rev, body: structuredClone(body), n: (b[kind] as unknown[]).length, updated_at: new Date().toISOString() });
        return { rev, written: true };
      },
      async readSettings() {
        const { u } = need('readSettings');
        return u.settings ? structuredClone(u.settings) : null;
      },
      async pushSettings(body) {
        const { u } = need('pushSettings');
        if (u.settings && u.settings.body.updatedAt >= body.updatedAt) return null;
        u.settings = { rev: ++server.rev, body: structuredClone(body) };
        return u.settings.rev;
      },
      async exportData() {
        const { u } = need('export');
        return {
          format: 'hugo-zhongwen-account',
          version: 1,
          exportedAt: new Date().toISOString(),
          account: { user_id: u.id, email: u.email, provider: u.provider, role: u.role, created_at: '', last_seen: '', role_set_at: null },
          devices: [...u.devices].map(([device, d]) => ({ device, app: d.app, first_seen: '', last_seen: '' })),
          settings: u.settings?.body ?? null,
          progress: [...u.progress.values()].map((r) => ({ device: r.device, kind: r.kind, month: r.month, updatedAt: r.updated_at, data: r.body })),
        };
      },
      async deleteAccount() {
        const { s, u } = need('delete');
        if (u.role === 'admin') throw new AccountError('denied');
        if (Date.now() - s.at > 15 * 60000) throw new AccountError('reauth');
        server.users.delete(u.id);
        for (const [t, x] of server.sessions) if (x.userId === u.id) server.sessions.delete(t);
      },
      async adminListUsers() {
        const { s, u } = need('adminList');
        if (u.role !== 'admin' || s.aal !== 'aal2') throw new AccountError('denied');
        return [...server.users.values()].map((x) => ({
          user_id: x.id,
          email: x.email,
          provider: x.provider,
          role: x.role,
          created_at: '',
          last_seen: '',
          devices: x.devices.size,
          docs: x.progress.size,
          bytes: [...x.progress.values()].reduce((n, r) => n + JSON.stringify(r.body).length, 0),
        }));
      },
      async adminSetRole(userId, role) {
        const { s, u } = need('adminSetRole');
        if (u.role !== 'admin' || s.aal !== 'aal2') throw new AccountError('denied');
        const t = server.users.get(userId);
        if (!t || t.role === 'admin') throw new AccountError('denied');
        t.role = role;
      },
    };

    return {
      auth,
      backend,
      /** The session ends by itself on this device (refresh refused): removed from storage, SIGNED_OUT emitted. */
      expire() {
        const t = token();
        if (t) server.sessions.delete(t);
        storage.removeItem(AUTH_KEY);
        emit();
      },
    };
  }
}

/** localStorage for Node: one per browser profile (device). */
export class MemStorage implements Storage {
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
