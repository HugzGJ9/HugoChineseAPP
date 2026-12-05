# Supabase: accounts backend

Database part of the optional accounts feature (plan `.claude/plans/2026-12-05-accounts.md`). The app runs without it: with
no `SUPABASE_URL`/`SUPABASE_PUBLISHABLE_KEY` repository variables, the build has no account code at all.

| Path | What |
|---|---|
| `migrations/20261205000000_accounts.sql` | Tables, row level security, grants and the functions the app calls. |
| `tests/stub.sql` | Test-only stand-in for a fresh Supabase project (API roles, `auth.users`, `auth.uid()`, default grants). Never apply it to a real project. |
| `tests/rls.test.ts` | RLS, grant and function tests on PGlite (Postgres in WASM). Part of `npm test`; alone: `npx vitest run supabase/tests`. |

Stored shapes are additive only: never drop or rename a column a released app reads. A later change is a new migration
file, applied the same way, and gets its tests in `tests/`.

## Apply (once per project)

Supabase › SQL Editor › New query › paste the **whole** of `migrations/20261205000000_accounts.sql` › Run. It must run as
one script on a project that doesn't have these tables yet (a second run stops at "already exists" and changes nothing).

Then run this check. Every row must say `true`:

```sql
select c.relname as "table", c.relrowsecurity as rls_on
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
 order by 1;
```

## Make yourself admin (once, after your first sign-in in the app)

```sql
update public.accounts set role = 'admin', role_set_at = now() where email = '<your email>';
```

It must say 1 row. The app grants only standard ↔ premium; the admin role is only ever set here. Admin functions also need
a session verified with a second factor (aal2): set up two-step verification in the app under Settings › Account › Users.
An admin account can't delete itself from the app; delete it from Authentication › Users.

## Security Advisor

The Advisor flags `touch_account`, `push_progress`, `push_settings`, `delete_my_account`, `admin_list_users` and
`admin_set_role` as SECURITY DEFINER functions in an exposed schema. That is intended: they are the only writers of
`accounts`, `devices`, `progress` (`push_progress` enforces the device claim) and `account_settings` (`push_settings` keeps
the newer settings), run with a fixed empty
`search_path`, take the user from the signed JWT (`auth.uid()`), and the admin ones check role admin and aal2 inside.
`anon` can execute none of them. Any other finding is worth a look.

## Fallback if Delete account says "permission denied for table users"

`delete_my_account()` deletes the caller's rows and then their `auth.users` row (identities, sessions and factors
cascade). If Supabase ever stops letting a function delete from `auth.users`, move only that last step to an Edge Function;
the checks (recent sign-in, not the admin) and the row deletes stay in SQL.

1. SQL Editor: run the `create function public.delete_my_account()` statement from the migration again, written as
   `create or replace function`, without its last line `delete from auth.users where id = uid;`.
2. Edge Functions › Deploy a new function › name `delete-account`, "Verify JWT" on:

   ```ts
   import { createClient } from 'npm:@supabase/supabase-js@2';

   const cors = {
     'Access-Control-Allow-Origin': 'https://hugzgj9.github.io',
     'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
   };

   Deno.serve(async (req) => {
     if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
     const url = Deno.env.get('SUPABASE_URL')!;
     // As the caller: delete_my_account() checks the recent sign-in and the role, and deletes the rows.
     const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
       global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
     });
     const { data: { user } } = await asUser.auth.getUser();
     if (!user) return Response.json({ error: 'not signed in' }, { status: 401, headers: cors });
     const { error } = await asUser.rpc('delete_my_account');
     if (error) return Response.json({ error: error.message }, { status: 403, headers: cors });
     // Then the auth user, with the key that never leaves Supabase.
     const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
     const { error: gone } = await admin.auth.admin.deleteUser(user.id);
     if (gone) return Response.json({ error: gone.message }, { status: 500, headers: cors });
     return Response.json({ ok: true }, { headers: cors });
   });
   ```

3. The app then calls `functions.invoke('delete-account')` instead of `rpc('delete_my_account')`: a one-line change in the
   account library. The URL is on the same `<ref>.supabase.co` origin, so the CSP needs nothing new.

If step 2 fails after step 1 succeeded, the rows are already gone and the empty sign-in remains; deleting again (after a
fresh sign-in) finishes it.
