"""Sheets row swipe (iPhone 13, public mode, HSK 1; any build): left = status one step up, right = one step down,
committed on release with no tap; Not studied / Not known → Studying → Mastered; a swipe past the end of the ladder or
shorter than the threshold changes nothing; Undo reverts. The status icon and the Wrong toggle are on the row itself.
Real touch input through CDP. No personal data; screenshots go to E2E_OUT only when SHOTS=1."""
import asyncio, os, re, sys
from wbflag import signin_seen
from playwright.async_api import async_playwright, expect

U = os.environ.get('HUGO_URL', 'http://localhost:4173/HugoChineseAPP/')
S = os.environ.get('E2E_OUT', 'e2e-out').rstrip('/') + '/'
fail = []


def check(ok, what):
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        fail.append(what)


async def swipe(cdp, x, y, dist, steps=12, shot=None):
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
    for i in range(1, steps + 1):
        await asyncio.sleep(0.012)
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x + dist * i / steps, 'y': y}]})
    if shot:
        await shot()
    await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(**p.devices['iPhone 13'], service_workers='block')
        await signin_seen(ctx)
        pg = await ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        cdp = await ctx.new_cdp_session(pg)
        await pg.goto(U + '#/sheets')
        await pg.locator('.main:visible .ql-row').first.wait_for(timeout=20000)
        hz = await pg.locator('.main:visible .ql-row .ql-hz').first.inner_text()
        # Search keeps the row on screen when it moves to another status section.
        await pg.locator('.main:visible input[type=search]').first.fill(hz)
        await pg.evaluate('document.activeElement.blur()')  # no keyboard: the undo bar would sit over the row
        await asyncio.sleep(0.5)
        row = lambda: pg.locator('.main:visible .ql-row', has=pg.locator('.ql-hz', has_text=re.compile('^' + re.escape(hz) + '$'))).first
        status = lambda: row().locator('button.status-chip').get_attribute('aria-label')

        check(await row().locator('button.status-chip').is_visible(), 'status icon visible on the row')
        check(await row().get_by_role('button', name=f'Mark Wrong: {hz}').is_visible(), 'Wrong toggle visible on the row')
        check(await status() == 'Status: Not studied', f'{hz} starts Not studied')

        async def go(dist, want, what, shot=None):
            await row().scroll_into_view_if_needed()
            box = await row().bounding_box()
            await swipe(cdp, box['x'] + box['width'] / 2, box['y'] + 14, dist, shot=shot)  # top edge: the undo bar can cover the row's lower half
            try:
                await expect(row().locator('button.status-chip')).to_have_attribute('aria-label', f'Status: {want}', timeout=4000)
            except AssertionError:
                pass
            await asyncio.sleep(0.4)
            check(await status() == f'Status: {want}', f'{what} → {want} (got {await status()})')

        shot = None
        if os.environ.get('SHOTS'):
            os.makedirs(S, exist_ok=True)
            shot = lambda: pg.screenshot(path=S + 'swipe-mid.png')
        await go(-60, 'Not studied', 'short swipe left')
        await go(-200, 'Studying', 'swipe left', shot)
        await go(-200, 'Mastered', 'swipe left')
        await go(-200, 'Mastered', 'swipe left at the top')
        await go(200, 'Studying', 'swipe right')
        await go(200, 'Not known', 'swipe right')
        await go(200, 'Not known', 'swipe right at the bottom')
        await go(-200, 'Studying', 'swipe left from Not known')
        await pg.get_by_role('button', name='Undo').click()
        await expect(row().locator('button.status-chip')).to_have_attribute('aria-label', 'Status: Not known', timeout=4000)
        check(True, 'Undo reverts the last swipe')
        check(not await pg.get_by_role('menu').count(), 'no menu opened by a swipe')
        check(not errs, f'no page errors {errs}')
        await b.close()
    print('FAILED: ' + '; '.join(fail) if fail else 'all ok')
    sys.exit(1 if fail else 0)


asyncio.run(main())
