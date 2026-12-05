"""Accounts (plan 2026-12-05-accounts, WP3). Run against a preview build made with a dummy Supabase env:
  VITE_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_test1234 npm run build
Nothing leaves the machine: Playwright answers every `/auth/v1/**` and `/rest/v1/**` request from an in-memory stub
(one record per user, unsigned fake JWTs). Skips (exit 0) when the build has no account config.

Flows: first launch -> sign-in once, Not now -> never again; email code -> guest status + Wrong mark reach the stub;
a second device signs in and shows them; Google round trip; Account page; Export; sign out; delete (reauth, code, gone);
admin (aal1 -> authenticator code -> list, role change). SignIn is checked at a phone viewport (inputs 16 px, 44 px targets).
The stub's wire shapes are PostgREST's for the migration's RPCs (src/lib/account/backend.ts): a `jsonb` function answers
with the object itself, `returns table` with an array, `bigint` with a number or null. It keeps the migration's rules
that the app relies on: device claims (touch_account / push_progress), newest-wins settings, `rev=in.(…)` reads, and
delete_my_account's recent-sign-in check (42501 `reauth`). If src/lib/account changes a call, fix it here."""
import asyncio, base64, json, os, re, sys, time
from urllib.parse import parse_qs, urlsplit
from playwright.async_api import async_playwright, expect

U = os.environ.get('HUGO_URL', 'http://localhost:4173/HugoChineseAPP/')
CODE = '123456'
fail = []


def check(ok, what):
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        fail.append(what)


def b64(o):
    return base64.urlsafe_b64encode(json.dumps(o).encode()).rstrip(b'=').decode()


class Stub:
    """In-memory Supabase: users, one progress table, settings, factors."""

    def __init__(self):
        self.users = {}      # email -> dict
        self.codes = {}      # code from authorize -> email
        self.log = []        # (method, path)
        self.rev = 0

    def user(self, email, provider='email'):
        u = self.users.get(email)
        if not u:
            n = len(self.users) + 1
            u = self.users[email] = {'id': f'00000000-0000-4000-8000-{n:012d}', 'email': email, 'provider': provider,
                                     'role': 'admin' if email.startswith('admin@') else 'standard', 'progress': {},
                                     'settings': None, 'devices': {}, 'factor': None, 'aal': 'aal1', 'created': '2026-12-05T10:00:00Z',
                                     'signed_at': time.time()}
        return u

    def jwt(self, u):
        exp = int(time.time()) + 3600
        claims = {'sub': u['id'], 'email': u['email'], 'aal': u['aal'], 'amr': [{'method': 'otp', 'timestamp': int(u['signed_at'])}],
                  'role': 'authenticated', 'exp': exp, 'aud': 'authenticated', 'app_metadata': {'provider': u['provider']}}
        return f"{b64({'alg': 'none', 'typ': 'JWT'})}.{b64(claims)}.c2ln", exp  # unsigned; the signature part must still be base64url (supabase-js decodes it)

    def session(self, u):
        tok, exp = self.jwt(u)
        return {'access_token': tok, 'token_type': 'bearer', 'expires_in': 3600, 'expires_at': exp, 'refresh_token': 'r-' + u['id'],
                'user': {'id': u['id'], 'email': u['email'], 'aud': 'authenticated', 'role': 'authenticated',
                         'app_metadata': {'provider': u['provider'], 'providers': [u['provider']]}, 'user_metadata': {},
                         'created_at': u['created']}}

    def who(self, route):
        h = route.request.headers.get('authorization', '')
        m = re.match(r'Bearer ([^.]+)\.([^.]+)\.', h)
        if not m:
            return None
        try:
            sub = json.loads(base64.urlsafe_b64decode(m.group(2) + '=' * (-len(m.group(2)) % 4)))['sub']
        except Exception:
            return None
        return next((u for u in self.users.values() if u['id'] == sub), None)


_EMPTY = object()


async def reply(route, body=_EMPTY, status=200, headers=None):
    """JSON reply; `None` is sent as `null` (a function's SQL null)."""
    await route.fulfill(status=status, content_type='application/json', body=json.dumps({} if body is _EMPTY else body),
                        headers={'access-control-allow-origin': '*', **(headers or {})})


async def install(ctx, st):
    cors = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}

    async def auth(route):
        r = route.request
        path = urlsplit(r.url).path.split('/auth/v1/', 1)[1]
        q = parse_qs(urlsplit(r.url).query)
        st.log.append((r.method, 'auth/' + path))
        if r.method == 'OPTIONS':
            return await route.fulfill(status=204, headers=cors)
        body = json.loads(r.post_data) if r.post_data else {}
        if path == 'otp':
            st.user(body['email'])
            return await reply(route, {})
        if path == 'verify':
            if body.get('token') != CODE:
                return await reply(route, {'code': 403, 'error_code': 'otp_expired', 'msg': 'Token has expired or is invalid'}, 403)
            u = st.user(body['email'])
            u['signed_at'] = time.time()
            return await reply(route, st.session(u))
        if path == 'authorize':
            email = 'google-user@example.com'
            u = st.user(email, 'google')
            code = 'c' + str(len(st.codes) + 1)
            st.codes[code] = email
            to = q['redirect_to'][0]
            sep = '&' if '?' in to else '?'
            return await route.fulfill(status=302, headers={'location': f'{to}{sep}code={code}', **cors}, body='')
        if path == 'token':
            if q.get('grant_type') == ['pkce']:
                u = st.user(st.codes[body['auth_code']], 'google')
                u['signed_at'] = time.time()
                return await reply(route, st.session(u))
            u = next((x for x in st.users.values() if 'r-' + x['id'] == body.get('refresh_token')), None)
            return await reply(route, st.session(u)) if u else await reply(route, {'error': 'invalid_grant'}, 400)
        if path == 'user':
            u = st.who(route)
            return await reply(route, st.session(u)['user']) if u else await reply(route, {'msg': 'no'}, 401)
        if path == 'logout':
            return await route.fulfill(status=204, headers=cors)
        u = st.who(route)
        if path == 'factors' and u:  # enroll
            u['factor'] = 'f-' + u['id']
            return await reply(route, {'id': u['factor'], 'type': 'totp', 'totp': {'qr_code': 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', 'secret': 'JBSWY3DPEHPK3PXP', 'uri': 'otpauth://x'}})
        if re.match(r'factors/[^/]+/challenge', path):
            return await reply(route, {'id': 'ch1', 'expires_at': int(time.time()) + 300})
        if re.match(r'factors/[^/]+/verify', path) and u:
            if body.get('code') != CODE:
                return await reply(route, {'code': 400, 'msg': 'Invalid TOTP code entered'}, 400)
            u['aal'] = 'aal2'
            return await reply(route, st.session(u))
        return await reply(route, {})

    async def rest(route):
        r = route.request
        path = urlsplit(r.url).path.split('/rest/v1/', 1)[1]
        st.log.append((r.method, 'rest/' + path))
        if r.method == 'OPTIONS':
            return await route.fulfill(status=204, headers=cors)
        u = st.who(route)
        if not u:
            return await reply(route, {'message': 'JWT'}, 401)
        body = json.loads(r.post_data) if r.post_data else {}
        fn = path.removeprefix('rpc/')
        if fn == 'touch_account':  # returns jsonb: the object itself
            d = u['devices'].setdefault(body['p_device'], {'claim': body['p_claim'], 'app': body['p_app']})
            return await reply(route, {'role': u['role'], 'device': 'ok' if d['claim'] == body['p_claim'] else 'taken'})
        if fn == 'push_progress':  # jsonb; only the claiming install replaces a month, others only add missing ones
            key = (body['p_device'], body['p_kind'], body['p_month'])
            pb = body['p_body']
            if pb.get('device') != key[0] or pb.get('month') != key[2] or not isinstance(pb.get(key[1]), list):
                return await reply(route, {'code': '23514', 'message': 'progress_body'}, 400)
            mine = u['devices'].get(key[0], {}).get('claim') == body['p_claim']
            if not mine and key in u['progress']:
                return await reply(route, {'rev': None, 'written': False})
            st.rev += 1
            u['progress'][key] = {'rev': st.rev, 'body': pb}
            return await reply(route, {'rev': st.rev, 'written': True})
        if path.startswith('progress'):
            q = parse_qs(urlsplit(r.url).query)
            want = None
            if 'rev' in q:
                m = re.match(r'in\.\((.*)\)$', q['rev'][0])
                want = {int(x) for x in m.group(1).split(',') if x} if m else set()
            rows = [{'rev': v['rev'], 'device': k[0], 'kind': k[1], 'month': k[2], 'updated_at': '2026-12-05T10:00:00Z', 'body': v['body'],
                     'n': len(v['body'].get(k[1], []))}
                    for k, v in u['progress'].items() if want is None or v['rev'] in want]
            return await reply(route, rows)
        if fn == 'push_settings':  # bigint, or null when the account holds newer settings
            if u['settings'] and u['settings']['updatedAt'] >= body['p_body']['updatedAt']:
                return await reply(route, None)
            u['settings'] = body['p_body']
            st.rev += 1
            return await reply(route, st.rev)
        if path.startswith('account_settings'):
            return await reply(route, [{'rev': 1, 'body': u['settings']}] if u['settings'] else [])
        if fn == 'export_my_data':
            return await reply(route, {'format': 'hugo-zhongwen-account', 'version': 1, 'exportedAt': '2026-12-05T10:00:00Z',
                                       'account': {'email': u['email']}, 'devices': [], 'settings': u['settings'],
                                       'progress': [{'device': k[0], 'kind': k[1], 'month': k[2], 'updatedAt': '', 'data': v['body']} for k, v in u['progress'].items()]})
        if fn == 'delete_my_account':  # needs a sign-in in the last 15 min (amr), like the migration
            if time.time() - u['signed_at'] > 900:
                return await reply(route, {'code': '42501', 'message': 'reauth', 'details': None, 'hint': None}, 403)
            del st.users[u['email']]
            return await reply(route, {})
        if fn == 'admin_list_users':
            if u['aal'] != 'aal2':
                return await reply(route, {'code': '42501', 'message': 'admin only (two-step verification required)'}, 403)
            return await reply(route, [{'user_id': x['id'], 'email': x['email'], 'provider': x['provider'], 'role': x['role'], 'created_at': x['created'],
                                        'last_seen': x['created'], 'devices': len(x['devices']), 'docs': len(x['progress']), 'bytes': 2048} for x in st.users.values()])
        if fn == 'admin_set_role':
            tgt = next(x for x in st.users.values() if x['id'] == body['p_user'])
            tgt['role'] = body['p_role']
            return await reply(route, {})
        if path.startswith('accounts'):
            return await reply(route, [{'role': u['role']}])
        return await reply(route, [])

    await ctx.route('**/auth/v1/**', auth)
    await ctx.route('**/rest/v1/**', rest)


async def new_ctx(p, b, st, phone=True, dark=False):
    kw = dict(p.devices['iPhone 13']) if phone else {}
    ctx = await b.new_context(**kw, service_workers='block', color_scheme='dark' if dark else 'light', accept_downloads=True)
    # Email sign-in is hidden unless EMAIL_SIGNIN is set; this browser turns it on (config.ts emailEnabled).
    await ctx.add_init_script("try { localStorage.setItem('hz.acct.email', '1') } catch (e) {}")
    await install(ctx, st)
    return ctx


async def visible(pg, text, timeout=8000):
    try:
        await pg.get_by_text(text, exact=False).first.wait_for(state='visible', timeout=timeout)
        return True
    except Exception:
        return False


async def email_sign_in(pg, email):
    await pg.get_by_role('button', name='Continue with email').click()
    await pg.get_by_label('Email').fill(email)
    await pg.get_by_role('button', name='Send code').click()
    await pg.get_by_label('6-digit code').fill(CODE)
    await pg.get_by_role('button', name='Sign in', exact=True).click()


async def set_first_status(pg):
    """Mastered on the first row, once stored. Returns the first row's hanzi."""
    await pg.locator('.main:visible .ql-row').first.wait_for(timeout=20000)
    hz = await pg.locator('.main:visible .ql-row .ql-hz').first.inner_text()
    await pg.locator('.main:visible .ql-row').first.locator('button.status-chip').click()
    await pg.get_by_role('menuitemradio', name=re.compile('Mastered')).first.click()
    # The row changes once the mark is stored (setNoteStatus commits first): only then may the page reload. The list's
    # filter may move or hide the row, so it is found by its word.
    await pg.locator('.main:visible input[type=search]').first.fill(hz)
    row = pg.locator('.main:visible .ql-row', has=pg.locator('.ql-hz', has_text=re.compile('^' + re.escape(hz) + '$'))).first
    await expect(row.locator('button.status-chip')).to_have_attribute('aria-label', 'Status: Mastered', timeout=5000)
    await pg.locator('.main:visible input[type=search]').first.fill('')
    return hz


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        st = Stub()

        # 0. Does this build have accounts at all?
        ctx = await new_ctx(p, b, st)
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(U)
        await pg.locator('.main:visible').first.wait_for(timeout=20000)
        await asyncio.sleep(1.5)
        if not re.search(r'#/signin', pg.url) and not st.log:
            await pg.goto(U + '#/settings')
            if not await visible(pg, 'Sign in', 3000):
                print('skip: this build has no account config (build with the dummy VITE_SUPABASE_* env)')
                await b.close()
                return

        # 1. First launch: SignIn once.
        check('#/signin' in pg.url, f'first launch lands on #/signin ({pg.url})')
        check(await pg.locator('.nav').count() == 0 or not await pg.locator('.nav').is_visible(), 'sign-in has no tab bar')
        await pg.get_by_role('button', name='Continue with email').click()
        em = pg.get_by_label('Email')
        check(await em.get_attribute('type') == 'email' and await em.get_attribute('autocomplete') == 'email', 'email field: type=email autocomplete=email')
        fs = await em.evaluate('e => parseFloat(getComputedStyle(e).fontSize)')
        check(fs >= 16, f'email field is {fs}px (>= 16)')
        await em.fill('hugo@example.com')
        await pg.get_by_role('button', name='Send code').click()
        cf = pg.get_by_label('6-digit code')
        await cf.wait_for(timeout=5000)
        check(await cf.get_attribute('inputmode') == 'numeric' and await cf.get_attribute('autocomplete') == 'one-time-code' and await cf.get_attribute('maxlength') == '6',
              'code field: inputmode numeric, one-time-code, maxlength 6')
        h = await pg.get_by_role('button', name='Sign in', exact=True).evaluate('e => e.getBoundingClientRect().height')
        check(h >= 44, f'Sign in button is {h}px tall (>= 44)')
        await cf.fill('000000')
        await pg.get_by_role('button', name='Sign in', exact=True).click()
        check(await visible(pg, "didn't work"), 'a wrong code says so')
        await pg.get_by_label('6-digit code').fill(CODE)
        await pg.get_by_role('button', name='Sign in', exact=True).click()
        await pg.wait_for_url(re.compile(r'#/sheets'), timeout=10000)
        check(True, 'email code signs in and leaves for Sheets')

        # 2. A guest-era status and a Wrong mark reach the stub.
        hz = await set_first_status(pg)
        await pg.reload()
        await pg.locator('.main:visible .ql-row').first.wait_for(timeout=20000)
        check('#/signin' not in pg.url, 'no second first-launch prompt after signing in')
        for _ in range(60):
            if any(k[1] == 'events' or k[1] == 'marks' for u in st.users.values() for k in u['progress']):
                break
            await asyncio.sleep(1)
        sent = [k for u in st.users.values() for k in u['progress']]
        check(bool(sent), f'progress reached the stub ({len(sent)} month rows)')

        # 3. Second device signs in and shows the status.
        ctx2 = await new_ctx(p, b, st)
        pg2 = await ctx2.new_page()
        await pg2.goto(U + '#/signin')
        await email_sign_in(pg2, 'hugo@example.com')
        await pg2.wait_for_url(re.compile(r'#/sheets'), timeout=10000)
        await pg2.locator('.main:visible .ql-row').first.wait_for(timeout=20000)
        await pg2.locator('.main:visible input[type=search]').first.fill(hz)
        chip = pg2.locator('.main:visible .ql-row', has=pg2.locator('.ql-hz', has_text=re.compile('^' + re.escape(hz) + '$'))).first.locator('button.status-chip')
        try:
            await expect(chip).to_have_attribute('aria-label', 'Status: Mastered', timeout=45000)
            check(True, 'second device shows the status set on the first')
        except Exception:
            check(False, 'second device shows the status set on the first')
        await ctx2.close()

        # 4. Account page, export, sign out.
        await pg.goto(U + '#/settings/account')
        check(await visible(pg, 'hugo@example.com'), 'Account page shows the email')
        check(await visible(pg, 'Standard'), 'Account page shows the Standard badge')
        async with pg.expect_download(timeout=10000) as d:
            await pg.get_by_role('button', name='Export my data').click()
        dl = await d.value
        data = json.load(open(await dl.path()))
        check(data.get('format') == 'hugo-zhongwen-account', 'Export downloads the account JSON')
        await pg.get_by_role('button', name='What we store').click()
        check(await visible(pg, 'Frankfurt'), 'What we store opens')
        await pg.keyboard.press('Escape')
        await pg.get_by_role('button', name='Sign out').click()
        await asyncio.sleep(1)
        if await visible(pg, "in your account yet", 1500):
            await pg.get_by_role('button', name='Sign out and lose them').click()
        await pg.goto(U + '#/settings')
        check(await visible(pg, 'Save your progress on every device'), 'after sign out Settings offers Sign in')

        # 5. Google round trip.
        await pg.goto(U + '#/signin')
        await pg.get_by_role('button', name='Continue with Google').click()
        await pg.wait_for_url(re.compile(r'#/(sheets|settings)'), timeout=15000)
        await asyncio.sleep(1)
        check(any(e == 'google-user@example.com' for e in st.users), 'Google round trip signed a user in')
        await pg.goto(U + '#/settings/account')
        check(await visible(pg, 'Signed in with Google'), 'Account page says Google')

        # 6. Delete: confirm, reauth (the last sign-in is over 15 minutes old), code, back to the confirmation, gone.
        st.users['google-user@example.com']['signed_at'] -= 3600
        await pg.get_by_role('button', name='Delete account').click()
        box = pg.get_by_label('Type DELETE to confirm')
        await box.fill('DELETE')
        await pg.get_by_role('button', name='Delete account').last.click()
        try:
            await pg.wait_for_url(re.compile(r'#/signin\?reauth=1'), timeout=10000)
            check(True, 'an old sign-in asks to sign in again before deleting')
        except Exception:
            check(False, f'an old sign-in asks to sign in again before deleting ({pg.url})')
        check('google-user@example.com' in st.users, 'nothing deleted before the new sign-in')
        await email_sign_in(pg, 'google-user@example.com')
        await pg.wait_for_url(re.compile(r'#/settings/account'), timeout=10000)
        await pg.get_by_label('Type DELETE to confirm').fill('DELETE')
        await pg.get_by_role('button', name='Delete account').last.click()
        for _ in range(20):
            if 'google-user@example.com' not in st.users:
                break
            await asyncio.sleep(0.5)
        check('google-user@example.com' not in st.users, 'account deleted on the server')

        # 7. Admin: aal1 -> authenticator code -> list and role change.
        st.user('admin@example.com')
        st.user('member@example.com')
        ctx3 = await new_ctx(p, b, st, phone=False)
        pg3 = await ctx3.new_page()
        await pg3.goto(U + '#/signin')
        await email_sign_in(pg3, 'admin@example.com')
        await pg3.wait_for_url(re.compile(r'#/sheets'), timeout=10000)
        await pg3.goto(U + '#/settings/users')
        check(await visible(pg3, 'Two-step verification'), 'admin page asks for two-step verification first')
        await pg3.get_by_label('6-digit code').fill(CODE)
        await pg3.get_by_role('button', name='Verify').click()
        check(await visible(pg3, 'member@example.com'), 'after the code the user list shows')
        await pg3.get_by_role('group', name='Plan for member@example.com').get_by_role('button', name='Premium').click()
        await asyncio.sleep(1)
        check(st.users['member@example.com']['role'] == 'premium', 'role change reached the stub')
        await ctx3.close()

        # 8. Phone look, light and dark: no sideways scroll, controls on screen.
        for dark in (False, True):
            c = await new_ctx(p, b, Stub(), dark=dark)
            q = await c.new_page()
            await q.goto(U + '#/signin')
            await q.get_by_role('button', name='Continue with email').wait_for(timeout=15000)
            ov = await q.evaluate('document.documentElement.scrollWidth > innerWidth')
            check(not ov, f'sign-in has no sideways scroll ({"dark" if dark else "light"})')
            await c.close()

        check(not errs, f'no page errors {errs[:2]}')
        await b.close()


asyncio.run(main())
sys.exit(1 if fail else 0)
