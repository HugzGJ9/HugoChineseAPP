// Row level security, grants and the account functions of supabase/migrations, on PGlite (Postgres as WASM, plan D12).
// stub.sql recreates what a Supabase project has before the migration: API roles, auth.users, auth.uid()/auth.jwt() and
// Supabase's default grants (everything in `public` to anon and authenticated). So each test here proves one of our own
// revokes, policies or checks. Calls run as `authenticated` (or `anon`) with the JWT claims PostgREST would set, and
// every refusal asserts its SQLSTATE.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { PGlite, type Transaction } from '@electric-sql/pglite';

const here = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const STUB = here('./stub.sql');
const MIGRATION = here('../migrations/20261205000000_accounts.sql');

const TABLES = ['accounts', 'devices', 'progress', 'account_settings'];
const MiB = 1024 * 1024;

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STUB);
  await db.exec(MIGRATION);
});

// ---------------------------------------------------------------------------------------------------------------- helpers

interface User { id: string; email: string }
type Claims = Record<string, unknown>;

/** A new auth user (as the Supabase Auth server would create it). */
async function newUser(): Promise<User> {
  const id = randomUUID();
  const email = `${id.slice(0, 8)}@example.test`;
  await db.query('insert into auth.users (id, email) values ($1, $2)', [id, email]);
  return { id, email };
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** The claims of a fresh, one-factor session of `u`; `over` replaces any of them. */
function claims(u: User, over: Claims = {}): Claims {
  return {
    sub: u.id, email: u.email, role: 'authenticated', aal: 'aal1',
    amr: [{ method: 'otp', timestamp: nowSec() }], app_metadata: { provider: 'email' }, ...over,
  };
}

/**
 * Runs `fn` in one transaction as PostgREST would: `authenticated` with these JWT claims, or `anon` for null.
 * Commits when `fn` resolves, rolls back when it throws.
 */
function as<T>(c: Claims | null, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`set local role ${c ? 'authenticated' : 'anon'}`);
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(c ?? { role: 'anon' })]);
    return fn(tx);
  });
}

/** One query as `c`; rows only. */
async function q<T = Record<string, unknown>>(c: Claims | null, sql: string, params: unknown[] = []): Promise<T[]> {
  return as(c, async (tx) => (await tx.query<T>(sql, params)).rows);
}

/** The SQLSTATE `p` fails with, or 'ok'. */
async function state(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? `no code: ${String(e)}`;
  }
}

/** The error message `p` fails with. */
async function message(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

function eventsBody(device: string, month: string, events: unknown[][] = [['e1', 'n1', 1, 3]]) {
  return { device, month, fields: ['id', 'noteId', 'at', 'grade'], events };
}

function marksBody(device: string, month: string, marks: unknown[][] = [['m1', 'n1', 1, 'status:known']]) {
  return { device, month, v: 1, fields: ['id', 'noteId', 'at', 'kind'], marks };
}

async function touch(c: Claims, device: string, claim: string | null, app = 'test'): Promise<{ role: string; device: string }> {
  const [row] = await q<{ r: { role: string; device: string } }>(c, 'select public.touch_account($1, $2::uuid, $3) as r',
    [device, claim, app]);
  return row.r;
}

async function push(c: Claims, device: string, kind: string, month: string, body: unknown, claim: string | null) {
  const [row] = await q<{ r: { rev: number | null; written: boolean } }>(c,
    'select public.push_progress($1, $2, $3, $4::jsonb, $5::uuid) as r', [device, kind, month, JSON.stringify(body), claim]);
  return row.r;
}

async function pushSettings(c: Claims, body: unknown): Promise<number | null> {
  const [row] = await q<{ r: number | null }>(c, 'select public.push_settings($1::jsonb) as r', [JSON.stringify(body)]);
  return row.r;
}

/** Superuser view of one progress row (bypasses RLS). */
async function progressRow(user: string, device: string, kind: string, month: string) {
  const { rows } = await db.query<{ body: Record<string, unknown>; n: number; rev: number; updated_at: Date }>(
    'select body, n, rev, updated_at from public.progress where user_id = $1 and device = $2 and kind = $3 and month = $4',
    [user, device, kind, month]);
  return rows[0];
}

async function makeAdmin(u: User): Promise<void> {
  await touch(claims(u), 'admin-pc', randomUUID());
  await db.query("update public.accounts set role = 'admin', role_set_at = now() where user_id = $1", [u.id]);
}

async function roleOf(u: User): Promise<string | undefined> {
  const { rows } = await db.query<{ role: string }>('select role from public.accounts where user_id = $1', [u.id]);
  return rows[0]?.role;
}

// ------------------------------------------------------------------------------------------------------------------- meta

describe('meta', () => {
  it('turns row level security on for every public table', async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      "select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p') order by 1");
    expect(rows.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it('gives anon no privilege on any table and no EXECUTE on any public function', async () => {
    const { rows: tables } = await db.query<{ relname: string; any: boolean }>(`
      select c.relname, (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                          or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')) as any
        from pg_class c where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and c.relkind in ('r', 'p', 'S')`);
    expect(tables.length).toBeGreaterThanOrEqual(TABLES.length + 1);
    expect(tables.filter((t) => t.any)).toEqual([]);

    const { rows: fns } = await db.query<{ proname: string; nspname: string; anon: boolean; auth: boolean }>(`
      select p.proname, n.nspname, has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')`);
    const pub = fns.filter((f) => f.nspname === 'public');
    expect(pub.map((f) => f.proname).sort()).toEqual(['admin_list_users', 'admin_set_role', 'delete_my_account',
      'export_my_data', 'push_progress', 'push_settings', 'touch_account']);
    expect(fns.filter((f) => f.anon)).toEqual([]);
    expect(pub.every((f) => f.auth)).toBe(true);
    // Private helpers and triggers: nobody but the owner, and the schema itself is closed.
    expect(fns.filter((f) => f.nspname === 'private' && f.auth)).toEqual([]);
    const { rows: [schema] } = await db.query<{ anon: boolean; auth: boolean }>(
      "select has_schema_privilege('anon', 'private', 'USAGE') as anon, has_schema_privilege('authenticated', 'private', 'USAGE') as auth");
    expect(schema).toEqual({ anon: false, auth: false });
  });

  it('gives authenticated no DELETE anywhere, and no write on any table', async () => {
    const { rows } = await db.query<{ relname: string; del: boolean; trunc: boolean; ins: boolean; upd: boolean }>(`
      select c.relname, has_table_privilege('authenticated', c.oid, 'DELETE') as del,
             has_table_privilege('authenticated', c.oid, 'TRUNCATE') as trunc,
             has_any_column_privilege('authenticated', c.oid, 'INSERT') as ins,
             has_any_column_privilege('authenticated', c.oid, 'UPDATE') as upd
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')`);
    const by = Object.fromEntries(rows.map((r) => [r.relname, r]));
    for (const t of TABLES) expect([t, by[t].del, by[t].trunc]).toEqual([t, false, false]);
    for (const t of TABLES) expect([t, by[t].ins, by[t].upd]).toEqual([t, false, false]);
  });
});

// -------------------------------------------------------------------------------------------------------------- isolation

describe('isolation', () => {
  it("shows each user only their own rows of every table", async () => {
    const A = await newUser();
    const B = await newUser();
    const ca = randomUUID();
    await touch(claims(A), 'a-pc', ca);
    await push(claims(A), 'a-pc', 'events', '2026-11', eventsBody('a-pc', '2026-11'), ca);
    await pushSettings(claims(A), { v: 1, updatedAt: 5 });
    const cb = randomUUID();
    await touch(claims(B), 'b-pc', cb);
    await push(claims(B), 'b-pc', 'marks', '2026-11', marksBody('b-pc', '2026-11'), cb);
    await pushSettings(claims(B), { v: 1, updatedAt: 6 });

    for (const t of TABLES) {
      const rows = await q<{ user_id: string }>(claims(B), `select user_id from public.${t}`);
      expect([t, rows.length, rows.every((r) => r.user_id === B.id)]).toEqual([t, 1, true]);
    }
    expect(await q(claims(B), 'select 1 from public.progress where user_id = $1', [A.id])).toEqual([]);
  });

  it("refuses a direct insert for another user and changes none of their rows", async () => {
    const A = await newUser();
    const B = await newUser();
    const ca = randomUUID();
    await touch(claims(A), 'pc', ca);
    await push(claims(A), 'pc', 'events', '2026-10', eventsBody('pc', '2026-10'), ca);
    await pushSettings(claims(A), { v: 1, updatedAt: 1 });
    await touch(claims(B), 'pc', randomUUID());

    expect(await state(q(claims(B), 'insert into public.progress (user_id, device, kind, month, body) values ($1, $2, $3, $4, $5::jsonb)',
      [A.id, 'pc', 'events', '2026-09', JSON.stringify(eventsBody('pc', '2026-09'))]))).toBe('42501');
    expect(await state(q(claims(B), 'insert into public.account_settings (user_id, body) values ($1, $2::jsonb)',
      [A.id, JSON.stringify({ v: 1, updatedAt: 2 })]))).toBe('42501');

    const before = await progressRow(A.id, 'pc', 'events', '2026-10');
    expect(await state(q(claims(B), 'update public.progress set body = body where user_id = $1', [A.id]))).toBe('42501');
    expect(await state(q(claims(B), "update public.account_settings set body = '{\"v\":1,\"updatedAt\":99}' where user_id = $1",
      [A.id]))).toBe('42501');
    expect(await progressRow(A.id, 'pc', 'events', '2026-10')).toEqual(before);
    const { rows: [s] } = await db.query<{ body: { updatedAt: number } }>('select body from public.account_settings where user_id = $1', [A.id]);
    expect(s.body.updatedAt).toBe(1);
    // Moving one's own row to someone else is refused too.
    await push(claims(B), 'pc', 'events', '2026-10', eventsBody('pc', '2026-10'), null);
    expect(await state(q(claims(B), 'update public.progress set user_id = $1', [A.id]))).toBe('42501');
  });

  it("files push_progress with another user's device id and claim under the caller only", async () => {
    const A = await newUser();
    const B = await newUser();
    const ca = randomUUID();
    await touch(claims(A), 'shared', ca);
    await push(claims(A), 'shared', 'events', '2026-08', eventsBody('shared', '2026-08', [['a', 'n', 1, 3]]), ca);
    const before = await progressRow(A.id, 'shared', 'events', '2026-08');

    // B has no device "shared": the push is an insert-if-absent into B's own account.
    const r = await push(claims(B), 'shared', 'events', '2026-08', eventsBody('shared', '2026-08', [['b', 'n', 1, 1]]), ca);
    expect(r.written).toBe(true);
    expect(await progressRow(A.id, 'shared', 'events', '2026-08')).toEqual(before);
    expect((await progressRow(B.id, 'shared', 'events', '2026-08')).body.events).toEqual([['b', 'n', 1, 1]]);
  });

  it('lets anon read nothing and call nothing', async () => {
    const A = await newUser();
    await touch(claims(A), 'pc', randomUUID());
    for (const t of TABLES) expect([t, await state(q(null, `select * from public.${t}`))]).toEqual([t, '42501']);
    const calls = [
      "select public.touch_account('pc', gen_random_uuid(), 'x')",
      `select public.push_progress('pc', 'events', '2026-01', '${JSON.stringify(eventsBody('pc', '2026-01'))}'::jsonb, null)`,
      `select public.push_settings('{"v":1,"updatedAt":1}'::jsonb)`,
      'select public.export_my_data()',
      'select public.delete_my_account()',
      'select * from public.admin_list_users()',
      `select public.admin_set_role('${A.id}', 'premium')`,
    ];
    for (const sql of calls) expect([sql, await state(q(null, sql))]).toEqual([sql, '42501']);
  });

  it('refuses a signed-in role without a user id', async () => {
    const noSub = { role: 'authenticated', aal: 'aal1' };
    expect(await state(q(noSub, "select public.touch_account('pc', gen_random_uuid(), 'x')"))).toBe('28000');
    expect(await state(q(noSub, `select public.push_settings('{"v":1,"updatedAt":1}'::jsonb)`))).toBe('28000');
    expect(await state(q(noSub, 'select public.delete_my_account()'))).toBe('28000');
  });
});

// ----------------------------------------------------------------------------------------------------------- device claim

describe('device claim', () => {
  it('answers taken to a second install and keeps the first one', async () => {
    const A = await newUser();
    const c1 = randomUUID();
    const c2 = randomUUID();
    expect(await touch(claims(A), 'phone', c1, 'v1')).toEqual({ role: 'standard', device: 'ok' });
    expect(await touch(claims(A), 'phone', c2, 'v2')).toEqual({ role: 'standard', device: 'taken' });
    expect(await touch(claims(A), 'phone', c1, 'v3')).toEqual({ role: 'standard', device: 'ok' });
    const [d] = await q<{ claim: string; app: string }>(claims(A), 'select claim, app from public.devices');
    expect(d).toEqual({ claim: c1, app: 'v3' });
  });

  it('replaces a month only with the right claim; any other caller inserts only absent months', async () => {
    const A = await newUser();
    const c1 = randomUUID();
    const c2 = randomUUID();
    await touch(claims(A), 'phone', c1);
    const first = await push(claims(A), 'phone', 'events', '2026-07', eventsBody('phone', '2026-07', [['1', 'n', 1, 3]]), c1);
    const again = await push(claims(A), 'phone', 'events', '2026-07', eventsBody('phone', '2026-07', [['2', 'n', 1, 3]]), c1);
    expect(first.written && again.written).toBe(true);
    expect(again.rev).toBeGreaterThan(first.rev!);
    const held = await progressRow(A.id, 'phone', 'events', '2026-07');
    expect(held.body.events).toEqual([['2', 'n', 1, 3]]);

    for (const claim of [c2, null]) {
      const r = await push(claims(A), 'phone', 'events', '2026-07', eventsBody('phone', '2026-07', [['x', 'n', 1, 1]]), claim);
      expect(r).toEqual({ rev: null, written: false });
      expect(await progressRow(A.id, 'phone', 'events', '2026-07')).toEqual(held);
    }
    const fresh = await push(claims(A), 'phone', 'marks', '2026-07', marksBody('phone', '2026-07'), c2);
    expect(fresh.written).toBe(true);
    const unknownDevice = await push(claims(A), 'tablet', 'events', '2026-07', eventsBody('tablet', '2026-07'), null);
    expect(unknownDevice.written).toBe(true);
  });

  it('refuses the 51st device but still touches the 50 it has', async () => {
    const A = await newUser();
    for (let i = 1; i <= 50; i++) expect((await touch(claims(A), `d${i}`, randomUUID())).device).toBe('ok');
    expect(await state(touch(claims(A), 'd51', randomUUID()))).toBe('54000');
    const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from public.devices where user_id = $1', [A.id])
      .then((r) => r.rows);
    expect(n).toBe(50);
    expect((await touch(claims(A), 'd7', randomUUID())).device).toBe('taken');
  });

  it('refuses a bad device id or a missing claim', async () => {
    const A = await newUser();
    for (const [dev, claim] of [['', randomUUID()], ['a/b', randomUUID()], ['x'.repeat(41), randomUUID()], ['pc', null]] as const) {
      expect([dev, await state(touch(claims(A), dev, claim))]).toEqual([dev, '22023']);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------ body checks

describe('body checks', () => {
  it('rejects a body whose device, month or kind does not match its row', async () => {
    const A = await newUser();
    const cases: [string, string, string, unknown][] = [
      ['pc', 'events', '2026-05', eventsBody('other', '2026-05')],
      ['pc', 'events', '2026-05', eventsBody('pc', '2026-04')],
      ['pc', 'events', '2026-05', marksBody('pc', '2026-05')],
      ['pc', 'marks', '2026-05', eventsBody('pc', '2026-05')],
      ['pc', 'notes', '2026-05', { device: 'pc', month: '2026-05', notes: [] }],
      ['pc', 'events', '2026-13', eventsBody('pc', '2026-13')],
      ['p c', 'events', '2026-05', eventsBody('p c', '2026-05')],
      ['pc', 'events', '2026-05', { device: 'pc', month: '2026-05', events: {} }],
      // A missing key gives NULL, which a plain CHECK lets through.
      ['pc', 'events', '2026-05', { month: '2026-05', events: [] }],
      ['pc', 'events', '2026-05', { device: 'pc', events: [] }],
      ['pc', 'events', '2026-05', { device: 'pc', month: '2026-05' }],
    ];
    for (const [dev, kind, month, body] of cases) {
      expect([dev, kind, month, await state(push(claims(A), dev, kind, month, body, null))]).toEqual([dev, kind, month, '23514']);
    }
    expect(await state(q(claims(A), 'select public.push_progress($1, $2, $3, $4::jsonb, null)', ['pc', 'events', '2026-05', '[1]'])))
      .toBe('23514');
  });

  it('rejects a body over 2 MB', async () => {
    const A = await newUser();
    const body = (size: number) => eventsBody('pc', '2026-03', [['id', 'x'.repeat(size)]]);
    const base = JSON.stringify(body(0)).length + 20; // jsonb's text form adds a space after each ':' and ','
    expect(await state(push(claims(A), 'pc', 'events', '2026-03', body(2_000_001), null))).toBe('23514');
    expect((await push(claims(A), 'pc', 'events', '2026-03', body(2_000_000 - base), null)).written).toBe(true);
  });

  it('holds an account to 5,000 rows', async () => {
    const A = await newUser();
    await db.transaction(async (tx) => {
      await tx.query('set local session_replication_role = replica'); // skip the stamping trigger for the bulk load
      await tx.query(`
        insert into public.progress (user_id, device, kind, month, body, n, rev)
        select $1, 'd' || g, 'events', '2026-01',
               jsonb_build_object('device', 'd' || g, 'month', '2026-01', 'fields', '[]'::jsonb, 'events', '[]'::jsonb),
               0, nextval('private.rev_seq')
          from generate_series(1, 4999) g`, [A.id]);
    });
    expect((await push(claims(A), 'x1', 'events', '2026-01', eventsBody('x1', '2026-01'), null)).written).toBe(true);
    expect(await state(push(claims(A), 'x2', 'events', '2026-01', eventsBody('x2', '2026-01'), null))).toBe('54000');
    // A full account can still replace its own months.
    const c = randomUUID();
    await touch(claims(A), 'd1', c);
    expect((await push(claims(A), 'd1', 'events', '2026-01', eventsBody('d1', '2026-01'), c)).written).toBe(true);
    const [{ n }] = (await db.query<{ n: number }>('select count(*)::int as n from public.progress where user_id = $1', [A.id])).rows;
    expect(n).toBe(5000);
    // Another account is not affected.
    const B = await newUser();
    expect((await push(claims(B), 'x2', 'events', '2026-01', eventsBody('x2', '2026-01'), null)).written).toBe(true);
  });

  it('holds an account to 30 MB', async () => {
    const A = await newUser();
    // Random base64 does not compress, so each stored body takes about its own size.
    const big = (month: string) => eventsBody('pc', month, [['id', randomBytes(1_440_000).toString('base64')]]);
    const used = async () => (await db.query<{ b: number }>(
      'select coalesce(sum(pg_column_size(body)), 0)::bigint as b from public.progress where user_id = $1', [A.id])).rows[0].b;
    let refused = '';
    let accepted = 0;
    for (let i = 1; i <= 12 && !refused; i++) {
      const month = `2025-${String(i).padStart(2, '0')}`;
      const s = await state(push(claims(A), 'pc', 'events', month, big(month), null));
      if (s === 'ok') accepted++;
      else refused = s;
    }
    for (let i = 1; i <= 12 && !refused; i++) {
      const month = `2024-${String(i).padStart(2, '0')}`;
      const s = await state(push(claims(A), 'pc', 'events', month, big(month), null));
      if (s === 'ok') accepted++;
      else refused = s;
    }
    expect(refused).toBe('54000');
    const total = await used();
    expect(total).toBeLessThanOrEqual(30 * MiB);
    expect(total + total / accepted).toBeGreaterThan(30 * MiB);
    expect(accepted).toBeGreaterThanOrEqual(15);
  });

  it('sets n, rev and updated_at on the server; clients cannot write them, or any progress column', async () => {
    const A = await newUser();
    const c = randomUUID();
    await touch(claims(A), 'pc', c);
    const insert = (cols: string, vals: string) => q(claims(A),
      `insert into public.progress (user_id, device, kind, month, body${cols}) values ($1, 'pc', 'events', '2026-02', $2::jsonb${vals})`,
      [A.id, JSON.stringify(eventsBody('pc', '2026-02'))]);
    for (const [cols, vals] of [['', ''], [', n', ', 999'], [', rev', ', 1'], [', updated_at', ", '2000-01-01'"]]) {
      expect([cols, await state(insert(cols, vals))]).toEqual([cols, '42501']);
    }

    const { rows: [{ m }] } = await db.query<{ m: number }>('select coalesce(max(rev), 0)::bigint as m from public.progress');
    await push(claims(A), 'pc', 'events', '2026-02', eventsBody('pc', '2026-02', [['a'], ['b'], ['c']]), c);
    const one = await progressRow(A.id, 'pc', 'events', '2026-02');
    expect(one.n).toBe(3);
    expect(one.rev).toBeGreaterThan(m);

    for (const set of ['body = body', 'n = 0', 'rev = 1', "updated_at = '2000-01-01'", "month = '2026-03'"]) {
      expect([set, await state(q(claims(A), `update public.progress set ${set} where user_id = $1`, [A.id]))]).toEqual([set, '42501']);
    }
    expect(await progressRow(A.id, 'pc', 'events', '2026-02')).toEqual(one);
    await push(claims(A), 'pc', 'events', '2026-02', eventsBody('pc', '2026-02', [[1]]), c);
    const two = await progressRow(A.id, 'pc', 'events', '2026-02');
    expect(two.n).toBe(1);
    expect(two.rev).toBeGreaterThan(one.rev);
  });

  it("refuses a direct write that would bypass push_progress's device claim", async () => {
    const A = await newUser();
    const c1 = randomUUID();
    await touch(claims(A), 'phone', c1);
    await push(claims(A), 'phone', 'events', '2026-06', eventsBody('phone', '2026-06', [['mine', 'n', 1, 3]]), c1);
    const held = await progressRow(A.id, 'phone', 'events', '2026-06');
    // A second install of the same account (no claim) tries to replace the month directly, or to add one.
    const other = JSON.stringify(eventsBody('phone', '2026-06', [['other', 'n', 1, 1]]));
    expect(await state(q(claims(A), "update public.progress set body = $2::jsonb where user_id = $1 and device = 'phone'",
      [A.id, other]))).toBe('42501');
    expect(await state(q(claims(A), "insert into public.progress (user_id, device, kind, month, body) values ($1, 'phone', 'events', '2026-06', $2::jsonb) on conflict do nothing",
      [A.id, other]))).toBe('42501');
    expect(await state(q(claims(A), "insert into public.progress (user_id, device, kind, month, body) values ($1, 'phone', 'marks', '2026-06', $2::jsonb)",
      [A.id, JSON.stringify(marksBody('phone', '2026-06'))]))).toBe('42501');
    expect(await progressRow(A.id, 'phone', 'events', '2026-06')).toEqual(held);
    expect(await progressRow(A.id, 'phone', 'marks', '2026-06')).toBeUndefined();
  });

  it('spends no rev and checks no storage budget when an unclaimed push finds its month already stored', async () => {
    const A = await newUser();
    const lastRev = async () => (await db.query<{ v: number }>('select last_value::bigint as v from private.rev_seq')).rows[0].v;
    await push(claims(A), 'pc', 'events', '2021-01', eventsBody('pc', '2021-01'), null);
    const held = await progressRow(A.id, 'pc', 'events', '2021-01');
    const before = await lastRev();
    expect(await push(claims(A), 'pc', 'events', '2021-01', eventsBody('pc', '2021-01', [['x', 'n', 1, 1]]), null))
      .toEqual({ rev: null, written: false });
    expect(await lastRev()).toBe(before);
    expect(await progressRow(A.id, 'pc', 'events', '2021-01')).toEqual(held);

    // Fill the account to just under 30 MB with other months (bulk load, no trigger).
    const big = (month: string) => JSON.stringify(eventsBody('pc', month, [['id', randomBytes(1_400_000).toString('base64')]]));
    await db.transaction(async (tx) => {
      await tx.query('set local session_replication_role = replica');
      for (let i = 1; i <= 16; i++) {
        const month = i <= 12 ? `2023-${String(i).padStart(2, '0')}` : `2022-${String(i - 12).padStart(2, '0')}`;
        await tx.query(`insert into public.progress (user_id, device, kind, month, body, n, rev)
                        values ($1, 'pc', 'events', $2, $3::jsonb, 1, nextval('private.rev_seq'))`, [A.id, month, big(month)]);
      }
    });
    // A new big month no longer fits; the same body for the stored month is a no-op, not 'account storage full'.
    expect(await state(push(claims(A), 'pc', 'events', '2021-02', JSON.parse(big('2021-02')), null))).toBe('54000');
    const before2 = await lastRev();
    expect(await push(claims(A), 'pc', 'events', '2021-01', JSON.parse(big('2021-01')), null)).toEqual({ rev: null, written: false });
    expect(await lastRev()).toBe(before2);
    expect(await progressRow(A.id, 'pc', 'events', '2021-01')).toEqual(held);
  });
});

// --------------------------------------------------------------------------------------------------------------- settings

describe('settings', () => {
  it('keeps newer settings (null returned) and replaces older ones', async () => {
    const A = await newUser();
    const r1 = await pushSettings(claims(A), { v: 1, updatedAt: 100, newVocab: 10 });
    expect(r1).toEqual(expect.any(Number));
    expect(await pushSettings(claims(A), { v: 1, updatedAt: 50, newVocab: 1 })).toBeNull();
    expect(await pushSettings(claims(A), { v: 1, updatedAt: 100, newVocab: 2 })).toBeNull();
    const r2 = await pushSettings(claims(A), { v: 1, updatedAt: 200, newVocab: 20 });
    expect(r2).toBeGreaterThan(r1!);
    const [s] = await q<{ body: { newVocab: number }; rev: number }>(claims(A), 'select body, rev from public.account_settings');
    expect(s).toEqual({ body: { v: 1, updatedAt: 200, newVocab: 20 }, rev: r2 });
  });

  it("refuses a direct write that would bypass push_settings's newer-wins rule", async () => {
    const A = await newUser();
    const r = await pushSettings(claims(A), { v: 1, updatedAt: 100, newVocab: 10 });
    const older = JSON.stringify({ v: 1, updatedAt: 1, newVocab: 1 });
    expect(await state(q(claims(A), 'update public.account_settings set body = $1::jsonb', [older]))).toBe('42501');
    expect(await state(q(claims(A), 'insert into public.account_settings (user_id, body) values ($1, $2::jsonb) on conflict (user_id) do nothing',
      [A.id, older]))).toBe('42501');
    const B = await newUser();
    expect(await state(q(claims(B), 'insert into public.account_settings (user_id, body) values ($1, $2::jsonb)', [B.id, older]))).toBe('42501');
    expect(await q(claims(B), 'select 1 from public.account_settings')).toEqual([]);
    const [s] = await q<{ body: unknown; rev: number }>(claims(A), 'select body, rev from public.account_settings');
    expect(s).toEqual({ body: { v: 1, updatedAt: 100, newVocab: 10 }, rev: r });
  });

  it('rejects settings without a numeric updatedAt or over 20 KB', async () => {
    const A = await newUser();
    expect(await state(pushSettings(claims(A), { v: 1 }))).toBe('23514');
    expect(await state(pushSettings(claims(A), { v: 1, updatedAt: '5' }))).toBe('23514');
    expect(await state(pushSettings(claims(A), [1]))).toBe('23514');
    expect(await state(pushSettings(claims(A), 'x'))).toBe('23514');
    expect(await state(pushSettings(claims(A), { v: 1, updatedAt: 1, pad: 'x'.repeat(20_000) }))).toBe('23514');
  });
});

// ------------------------------------------------------------------------------------------------------------------ roles

describe('roles', () => {
  it('refuses the admin functions and role writes to a non-admin, with or without a second factor', async () => {
    const U = await newUser();
    const V = await newUser();
    await touch(claims(U), 'pc', randomUUID());
    await touch(claims(V), 'pc', randomUUID());
    for (const aal of ['aal1', 'aal2']) {
      const c = claims(U, { aal });
      expect([aal, await state(q(c, 'select * from public.admin_list_users()'))]).toEqual([aal, '42501']);
      expect([aal, await state(q(c, 'select public.admin_set_role($1, $2)', [V.id, 'premium']))]).toEqual([aal, '42501']);
      expect([aal, await state(q(c, 'select public.admin_set_role($1, $2)', [U.id, 'premium']))]).toEqual([aal, '42501']);
      expect([aal, await state(q(c, "update public.accounts set role = 'admin' where user_id = $1", [U.id]))]).toEqual([aal, '42501']);
      expect([aal, await state(q(c, "insert into public.accounts (user_id, role) values ($1, 'admin')", [randomUUID()]))])
        .toEqual([aal, '42501']);
    }
    expect([await roleOf(U), await roleOf(V)]).toEqual(['standard', 'standard']);
  });

  it('hides role_set_by from the account owner but keeps the other account columns readable', async () => {
    const admin = await newUser();
    const U = await newUser();
    await makeAdmin(admin);
    await touch(claims(U), 'pc', randomUUID());
    await q(claims(admin, { aal: 'aal2' }), 'select public.admin_set_role($1, $2)', [U.id, 'premium']);
    for (const sql of ['select role_set_by from public.accounts', 'select * from public.accounts',
      'select to_jsonb(a) from public.accounts a', "select 1 from public.accounts where role_set_by is not null"]) {
      expect([sql, await state(q(claims(U), sql))]).toEqual([sql, '42501']);
    }
    const [a] = await q<Record<string, unknown>>(claims(U),
      'select user_id, email, provider, role, created_at, last_seen, role_set_at from public.accounts');
    expect(a).toMatchObject({ user_id: U.id, role: 'premium' });
    expect(a.role_set_at).not.toBeNull();
    const [{ x }] = await q<{ x: { account: Record<string, unknown> } }>(claims(U), 'select public.export_my_data() as x');
    expect(Object.keys(x.account).sort()).toEqual(['created_at', 'email', 'last_seen', 'provider', 'role', 'role_set_at', 'user_id']);
    expect(JSON.stringify(x)).not.toContain(admin.id);
  });

  it('takes email and provider from the JWT and never changes the role on touch', async () => {
    const U = await newUser();
    await touch(claims(U, { email: 'first@example.test', app_metadata: { provider: 'google' } }), 'pc', randomUUID());
    await db.query("update public.accounts set role = 'premium' where user_id = $1", [U.id]);
    const r = await touch(claims(U, { email: 'second@example.test', role: 'service_role' }), 'pc', randomUUID());
    expect(r.role).toBe('premium');
    const [a] = await q<{ email: string; provider: string; role: string }>(claims(U), 'select email, provider, role from public.accounts');
    expect(a).toEqual({ email: 'second@example.test', provider: 'email', role: 'premium' });
  });

  it('refuses an admin whose session has one factor only', async () => {
    const admin = await newUser();
    const U = await newUser();
    await makeAdmin(admin);
    await touch(claims(U), 'pc', randomUUID());
    expect(await state(q(claims(admin), 'select * from public.admin_list_users()'))).toBe('42501');
    expect(await state(q(claims(admin, { aal: undefined }), 'select * from public.admin_list_users()'))).toBe('42501');
    expect(await state(q(claims(admin), 'select public.admin_set_role($1, $2)', [U.id, 'premium']))).toBe('42501');
    expect(await roleOf(U)).toBe('standard');
  });

  it('gives an admin at aal2 counts but no bodies, and premium <-> standard', async () => {
    const admin = await newUser();
    const U = await newUser();
    await makeAdmin(admin);
    const c = randomUUID();
    await touch(claims(U), 'pc', c);
    await touch(claims(U), 'phone', randomUUID());
    await push(claims(U), 'pc', 'events', '2026-11', eventsBody('pc', '2026-11', [['secret-event', 'n', 1, 3]]), c);
    await push(claims(U), 'pc', 'marks', '2026-11', marksBody('pc', '2026-11'), c);
    await pushSettings(claims(U), { v: 1, updatedAt: 1 });

    const a2 = claims(admin, { aal: 'aal2' });
    const list = await q<Record<string, unknown>>(a2, 'select * from public.admin_list_users()');
    const row = list.find((r) => r.user_id === U.id)!;
    expect(Object.keys(row).sort()).toEqual(['bytes', 'created_at', 'devices', 'docs', 'email', 'last_seen', 'provider', 'role', 'user_id']);
    expect(row).toMatchObject({ email: U.email, provider: 'email', role: 'standard', devices: 2, docs: 2 });
    expect(row.bytes).toBeGreaterThan(0);
    expect(JSON.stringify(list)).not.toContain('secret-event');
    // No row access to anyone else's progress, even as admin.
    expect(await q(a2, 'select * from public.progress where user_id = $1', [U.id])).toEqual([]);

    await q(a2, 'select public.admin_set_role($1, $2)', [U.id, 'premium']);
    const { rows: [p] } = await db.query<{ role: string; role_set_by: string; role_set_at: Date | null }>(
      'select role, role_set_by, role_set_at from public.accounts where user_id = $1', [U.id]);
    expect(p.role).toBe('premium');
    expect(p.role_set_by).toBe(admin.id);
    expect(p.role_set_at).not.toBeNull();
    await q(a2, 'select public.admin_set_role($1, $2)', [U.id, 'standard']);
    expect(await roleOf(U)).toBe('standard');
    expect(await state(q(a2, 'select public.admin_set_role($1, $2)', [randomUUID(), 'premium']))).toBe('P0002');
  });

  it('never sets the admin role and never changes an admin row', async () => {
    const admin = await newUser();
    const other = await newUser();
    const U = await newUser();
    await makeAdmin(admin);
    await makeAdmin(other);
    await touch(claims(U), 'pc', randomUUID());
    const a2 = claims(admin, { aal: 'aal2' });
    for (const role of ['admin', 'owner', null]) {
      expect([role, await state(q(a2, 'select public.admin_set_role($1, $2)', [U.id, role]))]).toEqual([role, '22023']);
    }
    expect(await roleOf(U)).toBe('standard');
    for (const target of [other, admin]) {
      for (const role of ['standard', 'premium']) {
        expect(await state(q(a2, 'select public.admin_set_role($1, $2)', [target.id, role]))).toBe('P0002');
      }
      expect(await roleOf(target)).toBe('admin');
    }
  });
});

// ----------------------------------------------------------------------------------------------------------------- delete

describe('delete', () => {
  async function seeded(): Promise<User> {
    const u = await newUser();
    const c = randomUUID();
    await touch(claims(u), 'pc', c);
    await push(claims(u), 'pc', 'events', '2026-11', eventsBody('pc', '2026-11'), c);
    await push(claims(u), 'pc', 'marks', '2026-11', marksBody('pc', '2026-11'), c);
    await pushSettings(claims(u), { v: 1, updatedAt: 1 });
    return u;
  }

  async function counts(u: User): Promise<number[]> {
    const out: number[] = [];
    for (const [t, col] of [...TABLES.map((x) => [`public.${x}`, 'user_id']), ['auth.users', 'id']]) {
      out.push((await db.query<{ n: number }>(`select count(*)::int as n from ${t} where ${col} = $1`, [u.id])).rows[0].n);
    }
    return out;
  }

  it('asks for a recent sign-in', async () => {
    const A = await seeded();
    const before = await counts(A);
    for (const amr of [[{ method: 'otp', timestamp: nowSec() - 3600 }], [], undefined, 'otp']) {
      const p = q(claims(A, { amr }), 'select public.delete_my_account()');
      expect(await message(p)).toBe('reauth');
      expect(await state(q(claims(A, { amr }), 'select public.delete_my_account()'))).toBe('42501');
    }
    expect(await counts(A)).toEqual(before);
  });

  it("erases the caller's rows and auth user and leaves others intact", async () => {
    const A = await seeded();
    const B = await seeded();
    const bBefore = await counts(B);
    expect(bBefore).toEqual([1, 1, 2, 1, 1]);
    const fresh = claims(A, { amr: [{ method: 'oauth', timestamp: nowSec() - 4000 }, { method: 'otp', timestamp: nowSec() - 60 }] });
    await q(fresh, 'select public.delete_my_account()');
    expect(await counts(A)).toEqual([0, 0, 0, 0, 0]);
    expect(await counts(B)).toEqual(bBefore);
  });

  it('refuses the admin', async () => {
    const admin = await seeded();
    await db.query("update public.accounts set role = 'admin' where user_id = $1", [admin.id]);
    const before = await counts(admin);
    for (const aal of ['aal1', 'aal2']) {
      expect(await state(q(claims(admin, { aal }), 'select public.delete_my_account()'))).toBe('42501');
    }
    expect(await counts(admin)).toEqual(before);
  });
});

// ----------------------------------------------------------------------------------------------------------------- export

describe('export', () => {
  it("exports only the caller's rows, without claim tokens", async () => {
    const A = await newUser();
    const B = await newUser();
    const ca = randomUUID();
    const cb = randomUUID();
    await touch(claims(A), 'pc', ca);
    await push(claims(A), 'pc', 'events', '2026-11', eventsBody('pc', '2026-11'), ca);
    await push(claims(A), 'pc', 'marks', '2026-10', marksBody('pc', '2026-10'), ca);
    await pushSettings(claims(A), { v: 1, updatedAt: 3, lang: 'fr' });
    await touch(claims(B), 'pc', cb);
    await push(claims(B), 'pc', 'events', '2026-11', eventsBody('pc', '2026-11', [['b-only', 'n', 1, 1]]), cb);

    const [{ x }] = await q<{ x: Record<string, any> }>(claims(A), 'select public.export_my_data() as x');
    const text = JSON.stringify(x);
    expect(text).not.toContain(ca);
    expect(text).not.toContain(cb);
    expect(text).not.toContain(B.id);
    expect(text).not.toContain('b-only');
    expect(x).toMatchObject({ format: 'hugo-zhongwen-account', version: 1, settings: { v: 1, updatedAt: 3, lang: 'fr' } });
    expect(x.account.user_id).toBe(A.id);
    expect(Object.keys(x.account)).not.toContain('role_set_by');
    expect(x.devices).toHaveLength(1);
    expect(Object.keys(x.devices[0]).sort()).toEqual(['app', 'device', 'first_seen', 'last_seen']);
    expect(x.progress.map((p: { kind: string; month: string }) => `${p.kind}/${p.month}`)).toEqual(['events/2026-11', 'marks/2026-10']);
    expect(x.progress[0].data).toEqual(eventsBody('pc', '2026-11'));

    const [{ y }] = await q<{ y: Record<string, unknown> }>(claims(await newUser()), 'select public.export_my_data() as y');
    expect(y).toMatchObject({ account: null, devices: [], settings: null, progress: [] });
  });
});
