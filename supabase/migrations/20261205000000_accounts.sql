-- Accounts for Hugo 中文 (plan .claude/plans/2026-12-05-accounts.md). Stored shapes are additive: never drop or rename
-- a column a released app reads. Apply in the Supabase SQL editor (supabase/README.md). Tests: supabase/tests/.

create schema if not exists private;                        -- not exposed by the Data API
revoke all on schema private from public;
alter default privileges in schema private revoke execute on functions from public;
create sequence private.rev_seq;

-- 1. Accounts. No client writes: only the SECURITY DEFINER functions below.
create table public.accounts (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  email       text,
  provider    text,
  role        text not null default 'standard' check (role in ('standard', 'premium', 'admin')),
  created_at  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  role_set_at timestamptz,
  role_set_by uuid
);

-- 2. Devices. `claim` = random token of one app install: only that install replaces the device's months.
create table public.devices (
  user_id    uuid not null references auth.users (id) on delete cascade,
  device     text not null check (device ~ '^[A-Za-z0-9_-]{1,40}$'),
  claim      uuid not null,
  app        text check (char_length(app) <= 40),
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  primary key (user_id, device)
);

-- 3. Progress. One row = one sync file (events|marks / device / month); body = that file's JSON, public HSK ids only.
--    Authoritative for its device and month. n, rev, updated_at are set by the server.
create table public.progress (
  user_id    uuid not null references auth.users (id) on delete cascade,
  device     text not null check (device ~ '^[A-Za-z0-9_-]{1,40}$'),
  kind       text not null check (kind in ('events', 'marks')),
  month      text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  body       jsonb not null,
  n          integer not null default 0,
  rev        bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, device, kind, month),
  -- coalesce: a missing key gives NULL, and a CHECK that is NULL passes.
  constraint progress_body check (coalesce(
    jsonb_typeof(body) = 'object' and body ->> 'device' = device and body ->> 'month' = month
    and jsonb_typeof(body -> kind) = 'array' and octet_length(body::text) <= 2000000, false))
);
create unique index progress_rev on public.progress (rev);

-- 4. Study settings shared by the account's devices; the newest updatedAt wins (as settings.json).
create table public.account_settings (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  body       jsonb not null check (coalesce(jsonb_typeof(body) = 'object' and jsonb_typeof(body -> 'updatedAt') = 'number'
                                            and octet_length(body::text) <= 20000, false)),
  rev        bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- Server-set revision, row count and storage budget.
create function private.stamp_progress() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  cnt  bigint;
  used bigint;
begin
  new.rev := nextval('private.rev_seq');
  new.updated_at := now();
  new.n := case when jsonb_typeof(new.body -> new.kind) = 'array' then jsonb_array_length(new.body -> new.kind) else 0 end;
  select count(*), coalesce(sum(pg_column_size(p.body)), 0) into cnt, used
    from public.progress p
   where p.user_id = new.user_id
     and (p.device, p.kind, p.month) is distinct from (new.device, new.kind, new.month);
  if cnt >= 5000 or used + pg_column_size(new.body) > 30 * 1024 * 1024 then
    raise exception 'account storage full' using errcode = '54000';
  end if;
  return new;
end $$;
create trigger stamp_progress before insert or update on public.progress
  for each row execute function private.stamp_progress();

create function private.stamp_settings() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.rev := nextval('private.rev_seq');
  new.updated_at := now();
  return new;
end $$;
create trigger stamp_settings before insert or update on public.account_settings
  for each row execute function private.stamp_settings();

-- Row level security: every table, own rows only. Supabase grants everything in `public` to anon and authenticated by
-- default: take it all back, then grant the minimum. No DELETE grant anywhere (rows leave via delete_my_account).
-- progress and account_settings have no client write at all: rows change only through push_progress (device claim)
-- and push_settings (newer updatedAt wins).
-- accounts is readable without role_set_by (which admin set the role): column grants.
alter table public.accounts         enable row level security;
alter table public.devices          enable row level security;
alter table public.progress         enable row level security;
alter table public.account_settings enable row level security;

revoke all on public.accounts, public.devices, public.progress, public.account_settings from public, anon, authenticated;
grant select (user_id, email, provider, role, created_at, last_seen, role_set_at) on public.accounts to authenticated;
grant select on public.devices, public.progress, public.account_settings to authenticated;

create policy "own account: read" on public.accounts for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own devices: read" on public.devices for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own progress: read" on public.progress for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own settings: read" on public.account_settings for select to authenticated
  using (user_id = (select auth.uid()));

-- Admin = role admin AND a session verified with a second factor (aal2). Checked inside every admin function.
create function private.require_admin() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null
     or coalesce(auth.jwt() ->> 'aal', '') <> 'aal2'
     or not exists (select 1 from public.accounts a where a.user_id = uid and a.role = 'admin') then
    raise exception 'admin only (two-step verification required)' using errcode = '42501';
  end if;
  return uid;
end $$;

-- Sign-in and every start: account row from the signed JWT (never from the client), device claim. Returns the role.
create function public.touch_account(p_device text, p_claim uuid, p_app text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid  uuid := auth.uid();
  r    text;
  held uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if p_device is null or p_device !~ '^[A-Za-z0-9_-]{1,40}$' or p_claim is null then
    raise exception 'bad device' using errcode = '22023';
  end if;
  insert into public.accounts as a (user_id, email, provider)
  values (uid, auth.jwt() ->> 'email', auth.jwt() -> 'app_metadata' ->> 'provider')
  on conflict (user_id) do update set email = excluded.email, provider = excluded.provider, last_seen = now()
  returning a.role into r;
  if not exists (select 1 from public.devices d where d.user_id = uid and d.device = p_device)
     and (select count(*) from public.devices d where d.user_id = uid) >= 50 then
    raise exception 'too many devices' using errcode = '54000';
  end if;
  insert into public.devices as d (user_id, device, claim, app)
  values (uid, p_device, p_claim, left(p_app, 40))
  on conflict (user_id, device) do update set last_seen = now(), app = excluded.app
    where d.claim = excluded.claim
  returning d.claim into held;                               -- null: another install holds this id
  return jsonb_build_object('role', r, 'device', case when held is null then 'taken' else 'ok' end);
end $$;

-- One month of one device. The claiming install replaces it; any other month is stored only if the account has none.
-- SECURITY DEFINER: the only writer of progress (clients have no INSERT/UPDATE). Every row it touches is the caller's.
create function public.push_progress(p_device text, p_kind text, p_month text, p_body jsonb, p_claim uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r   bigint;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if exists (select 1 from public.devices d where d.user_id = uid and d.device = p_device and d.claim = p_claim) then
    insert into public.progress as p (user_id, device, kind, month, body)
    values (uid, p_device, p_kind, p_month, p_body)
    on conflict (user_id, device, kind, month) do update set body = excluded.body
    returning p.rev into r;
    return jsonb_build_object('rev', r, 'written', true);
  end if;
  -- Already stored: nothing to do. Checked first because the BEFORE trigger fires (spending a rev, checking the storage
  -- budget) before ON CONFLICT DO NOTHING finds the row; the ON CONFLICT still covers a concurrent insert.
  if exists (select 1 from public.progress p
              where p.user_id = uid and p.device = p_device and p.kind = p_kind and p.month = p_month) then
    return jsonb_build_object('rev', null, 'written', false);
  end if;
  insert into public.progress as p (user_id, device, kind, month, body)
  values (uid, p_device, p_kind, p_month, p_body)
  on conflict (user_id, device, kind, month) do nothing
  returning p.rev into r;
  return jsonb_build_object('rev', r, 'written', r is not null);
end $$;

-- Settings: kept when the account already holds newer ones (returns null then).
-- SECURITY DEFINER: the only writer of account_settings (clients have no INSERT/UPDATE); writes the caller's row only.
create function public.push_settings(p_body jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r   bigint;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  insert into public.account_settings as s (user_id, body) values (uid, p_body)
  on conflict (user_id) do update set body = excluded.body
    where (s.body ->> 'updatedAt')::numeric < (excluded.body ->> 'updatedAt')::numeric
  returning s.rev into r;
  return r;
end $$;

-- GDPR export: everything stored for the caller (RLS applies), without claim tokens.
create function public.export_my_data()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'format', 'hugo-zhongwen-account', 'version', 1, 'exportedAt', now(),
    'account', (select to_jsonb(a) from (select x.user_id, x.email, x.provider, x.role, x.created_at, x.last_seen,
                                                x.role_set_at from public.accounts x where x.user_id = auth.uid()) a),
    'devices', coalesce((select jsonb_agg(to_jsonb(d) - 'claim' - 'user_id' order by d.first_seen)
                           from public.devices d where d.user_id = auth.uid()), '[]'::jsonb),
    'settings', (select s.body from public.account_settings s where s.user_id = auth.uid()),
    'progress', coalesce((select jsonb_agg(jsonb_build_object('device', p.device, 'kind', p.kind, 'month', p.month,
                                                              'updatedAt', p.updated_at, 'data', p.body)
                                           order by p.kind, p.device, p.month)
                            from public.progress p where p.user_id = auth.uid()), '[]'::jsonb));
$$;

-- Erase the caller: every row, then the auth user (identities, sessions, factors cascade). Needs a recent sign-in.
create function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid       uuid := auth.uid();
  amr       jsonb := auth.jwt() -> 'amr';
  signed_at numeric;
begin
  if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
  if exists (select 1 from public.accounts a where a.user_id = uid and a.role = 'admin') then
    raise exception 'the admin account is deleted from the Supabase dashboard' using errcode = '42501';
  end if;
  select max((m ->> 'timestamp')::numeric) into signed_at
    from jsonb_array_elements(case when jsonb_typeof(amr) = 'array' then amr else '[]'::jsonb end) m;
  if signed_at is null or signed_at < extract(epoch from now()) - 900 then
    raise exception 'reauth' using errcode = '42501';
  end if;
  delete from public.progress where user_id = uid;
  delete from public.account_settings where user_id = uid;
  delete from public.devices where user_id = uid;
  delete from public.accounts where user_id = uid;
  delete from auth.users where id = uid;
end $$;

-- Admin: accounts with counts only (never bodies).
create function public.admin_list_users()
returns table (user_id uuid, email text, provider text, role text, created_at timestamptz, last_seen timestamptz,
               devices integer, docs integer, bytes bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return query
    select a.user_id, a.email, a.provider, a.role, a.created_at, a.last_seen,
           (select count(*)::integer from public.devices d where d.user_id = a.user_id),
           (select count(*)::integer from public.progress p where p.user_id = a.user_id),
           (select coalesce(sum(pg_column_size(p.body)), 0)::bigint from public.progress p where p.user_id = a.user_id)
      from public.accounts a
     order by a.created_at desc
     limit 2000;
end $$;

-- Admin: standard <-> premium only; an admin row is never changed here (the admin role is set in the SQL editor).
create function public.admin_set_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_admin();
begin
  if p_role is null or p_role not in ('standard', 'premium') then
    raise exception 'role must be standard or premium' using errcode = '22023';
  end if;
  update public.accounts a set role = p_role, role_set_at = now(), role_set_by = me
   where a.user_id = p_user and a.role <> 'admin';
  if not found then raise exception 'no such account, or it is an admin' using errcode = 'P0002'; end if;
end $$;

-- Functions: signed-in users only. Supabase grants EXECUTE on new public functions to anon by default.
revoke all on function public.touch_account(text, uuid, text), public.push_progress(text, text, text, jsonb, uuid),
  public.push_settings(jsonb), public.export_my_data(), public.delete_my_account(), public.admin_list_users(),
  public.admin_set_role(uuid, text) from public, anon;
grant execute on function public.touch_account(text, uuid, text), public.push_progress(text, text, text, jsonb, uuid),
  public.push_settings(jsonb), public.export_my_data(), public.delete_my_account(), public.admin_list_users(),
  public.admin_set_role(uuid, text) to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
