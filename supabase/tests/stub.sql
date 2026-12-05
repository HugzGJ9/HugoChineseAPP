-- Test stand-in for what a Supabase project has before our migration runs (plan D12). Used only by rls.test.ts on
-- PGlite: never apply it to a real project. It recreates the API roles, auth.users, auth.uid()/auth.jwt() and
-- Supabase's default grants, so the tests prove our own revokes and policies rather than missing grants.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;
create table auth.users (
  id    uuid primary key,
  email text
);

-- The claims PostgREST puts in `request.jwt.claims` for the request's JWT ('{}' for none).
create function auth.jwt() returns jsonb
language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

create function auth.uid() returns uuid
language sql stable as $$
  select (auth.jwt() ->> 'sub')::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on all functions in schema auth to anon, authenticated, service_role;

-- Supabase's defaults: the API roles may use `public`, and everything created there is granted to them.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
