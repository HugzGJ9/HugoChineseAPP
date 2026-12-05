"""Run against the preview build (LEXICON_SAMPLE=1 is fine). The HSK 3.0 lists in public mode (no workbook switch, no Excel):
tabs and counts, no Grammar and no Sync, a status kept after a reload, Cards from HSK 2 and the Wrong tag, the word panel's HSK
line, Review these, the 7-tap switch on Settings › About (Grammar and the workbook source appear), and a workbook word that
is green showing Mastered on its HSK row. Desktop 1280 and iPhone 13. Synthetic workbook from make_sample.py; no personal data."""
import asyncio, os, re, subprocess, sys
from wbflag import signin_seen
from playwright.async_api import async_playwright, expect

U = os.environ.get('HUGO_URL', 'http://localhost:4173/HugoChineseAPP/')
S = os.environ.get('E2E_OUT', 'e2e-out').rstrip('/') + '/'
XLSX = os.environ.get('HUGO_XLSX', '')
if not XLSX:
    os.makedirs(S, exist_ok=True)
    XLSX = S + 'hsk-sample.xlsx'
    subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'make_sample.py'), XLSX], check=True)
TABS = ['all', 'hsk:1', 'hsk:2', 'hsk:3', 'hsk:4', 'hsk:5', 'hsk:6', 'hsk:7-9']
COUNTS = {'hsk:1': 300, 'hsk:2': 200, 'hsk:3': 500, 'hsk:4': 1000, 'hsk:5': 1600, 'hsk:6': 1800, 'hsk:7-9': 5600}
fail = []


def check(ok, what):
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        fail.append(what)


async def tab(pg, key):
    await pg.locator(f'.sheets [role=tab][data-tab="{key}"]').click()


async def rows_ready(pg):
    await pg.locator('.main:visible .ql-row').first.wait_for(timeout=20000)


async def run(p, name, ctx_args, phone):
    print(f'-- {name}')
    b = await p.chromium.launch()
    ctx = await b.new_context(**ctx_args, service_workers='block')
    await signin_seen(ctx)
    pg = await ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    # The 7-tap gesture asks with a native confirm.
    dialogs = []
    pg.on('dialog', lambda d: (dialogs.append(d.message), asyncio.ensure_future(d.accept())))

    # ---- tabs ----
    await pg.goto(U + '#/sheets')
    await rows_ready(pg)
    keys = await pg.locator('.sheets [role=tab]').evaluate_all('e => e.map(x => x.dataset.tab)')
    check(keys == TABS, f'tabs: {keys}')
    check(await pg.locator('.sheets [role=tab][data-tab="hsk:1"]').get_attribute('aria-selected') == 'true', 'HSK 1 is selected')
    counts = {k: int((await pg.locator(f'[data-tab="{k}"] .hs-tab-n').inner_text()).replace(',', '')) for k in COUNTS}
    check(counts == COUNTS, f'counts {counts}')
    check('HSK 7–9' in await pg.locator('[data-tab="hsk:7-9"]').inner_text(), 'label reads "HSK 7–9"')
    check(await pg.locator('.main:visible .ql-row').count() > 10, 'HSK 1 rows shown')
    check(await pg.locator('.sheets [role=tab][data-tab="hsk:1"]').inner_text() != '', 'HSK 1 tab has text')
    await tab(pg, 'hsk:7-9')
    await pg.get_by_label('Search HSK 7–9').wait_for()
    await pg.get_by_text(re.compile('^Loading HSK')).wait_for(state='hidden', timeout=30000)
    await rows_ready(pg)
    check(True, 'HSK 7–9 loads after ready')
    await tab(pg, 'hsk:1')
    await rows_ready(pg)

    # ---- no workbook-only parts ----
    check(await pg.get_by_role('link', name='Grammar').count() == 0, 'no Grammar link in the tab bar')
    await pg.goto(U + '#/grammar')
    await pg.wait_for_timeout(500)
    await pg.wait_for_function("() => location.hash === '#/sheets'", timeout=5000)
    check(True, '#/grammar goes to #/sheets')
    await pg.goto(U + '#/report')
    await pg.wait_for_timeout(500)  # let the router settle before reading the hash
    await pg.wait_for_function("() => location.hash === '#/sheets'", timeout=5000)
    check(True, '#/report goes to #/sheets')
    await pg.goto(U + '#/settings')
    await pg.get_by_role('heading', name='Settings').first.wait_for()
    check(await pg.locator('#words-src').count() == 0, 'no #words-src in Settings')
    await pg.goto(U + '#/settings/advanced')
    await pg.locator('#about-version').wait_for(state='attached')
    check(await pg.locator('#sync').count() == 0, 'no #sync in Advanced')
    await pg.goto(U + '#/sheets')
    await rows_ready(pg)

    # ---- status kept ----
    row = pg.locator('.main:visible .ql-row').first
    hz = await row.locator('.ql-hz').get_attribute('aria-label')
    await row.locator('button.status-chip').dispatch_event('click')  # swipe action on phones
    await pg.get_by_role('menuitemradio', name='Mastered').click()
    # Status sections (UI-5): the row moves to the Mastered section at the end of the list, so search for it.
    async def by_hz():
        await pg.get_by_label('Search HSK 1').fill(hz)
        return pg.locator('.main:visible .ql-row').filter(has=pg.locator('.ql-hz[aria-label="%s"]' % hz)).first
    await expect((await by_hz()).locator('button.status-chip')).to_have_attribute('aria-label', 'Status: Mastered', timeout=5000)
    await pg.get_by_label('Search HSK 1').fill('')
    await pg.wait_for_timeout(600)
    await pg.reload()
    await rows_ready(pg)
    check(await (await by_hz()).locator('button.status-chip').get_attribute('aria-label') == 'Status: Mastered', f'{hz}: Mastered kept after a reload')

    # ---- panel ----
    await pg.get_by_role('button', name=hz, exact=True).first.click()
    wp = pg.locator('.wp-hsk').first
    await wp.wait_for(timeout=10000)
    check('HSK 1' in await wp.inner_text(), f'word panel shows "{(await wp.inner_text()).strip()}"')
    await pg.get_by_role('button', name='Close', exact=True).last.click()
    await pg.locator('.wp-hsk').first.wait_for(state='hidden')
    await pg.get_by_label('Search HSK 1').fill('')

    # ---- example sentences: panel and card back (plan 2026-12-04-hsk-examples WP3) ----
    ex = await pg.evaluate("""async (base) => {
      const ix = await (await fetch(base + 'hsk/v1/index.json')).json();
      if (!ix.x) return null;
      const f = await (await fetch(base + 'hsk/v1/' + ix.x.dir + '/1_0.json')).json();
      const lvl = await (await fetch(base + 'hsk/v1/1.json')).json();
      const id = Object.keys(f.w).find((k) => f.w[k].length === 2) || Object.keys(f.w)[0];
      if (!id) return null;
      const w = lvl.w.find((r) => r.i === id);
      return w ? { id, hz: w.w, list: f.w[id] } : null;
    }""", U)
    if not ex:
        print('skip examples: this build has no example files')
        if os.environ.get('CI'):
            check(False, 'examples: the build has example files')
    else:
        ehz, elist = ex['hz'], ex['list']
        await pg.get_by_label('Search HSK 1').fill(ehz)
        await pg.get_by_role('button', name=ehz, exact=True).first.click()
        await pg.locator('.hx .zb').first.wait_for(timeout=10000)
        check(await pg.locator('.hx .zb').count() == len(elist), f'panel: {len(elist)} example sentence(s) for {ehz}')
        order = await pg.evaluate("""() => { const h = [...document.querySelectorAll('.wx-sec')].map((e) => e.getAttribute('aria-label')); return [h.indexOf('Examples'), h.indexOf('Dictionary')]; }""")
        check(0 <= order[0] < order[1], f'panel: Examples before Dictionary {order}')
        check(await pg.locator('.hx .zt-w.head').count() >= 1, 'panel: the word is bold in the sentences')
        check(await pg.locator('.hx .zb-py').count() == len(elist), 'panel: each sentence has a pinyin line')
        first = pg.locator('.hx .zb-tr').first
        check((await first.inner_text()).strip() == elist[0]['e'], 'panel: translation is English')
        await pg.get_by_role('button', name='FR', exact=True).last.click()
        await pg.wait_for_timeout(300)
        fr = (await pg.locator('.hx .zb-tr').first.inner_text()).strip()
        check(fr == elist[0]['f'], f'panel: French shows the French translation ({fr!r})')
        more = pg.locator('.wx-sec[aria-label="More examples"]')
        if await more.count():
            txt = await more.inner_text()
            check(all(e['z'] not in txt for e in elist), 'panel: More examples holds none of the top sentences')
        else:
            check(True, 'panel: no More examples section (nothing left)')
        w = pg.locator('.hx .zt-w:not(.head)').first
        if await w.count():
            await w.click()
            await pg.locator('.pp-back').wait_for(timeout=5000)
            check(True, 'panel: tapping a word in a sentence pushes a level')
            await pg.locator('.pp-back').click()
            await pg.locator('.pp-back').wait_for(state='hidden')
        await pg.get_by_role('button', name='EN', exact=True).last.click()
        await pg.get_by_role('button', name='Close', exact=True).last.click()
        await pg.get_by_label('Search HSK 1').fill('')
        from urllib.parse import quote
        await pg.goto(U + '#/review?cards=' + quote(ex['id'] + '#recog', safe='') + '&fresh=' + quote(ex['id'] + '#recog', safe=''))
        await pg.get_by_text('New word', exact=True).wait_for(timeout=10000)
        # a new word opens on its back
        await pg.locator('.rv .back .hx .zb').first.wait_for(timeout=10000)
        check(await pg.locator('.rv .back .hx .zb').count() == len(elist), 'card back: shows the same sentences')
        if phone:
            check(await pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'iPhone: no sideways scroll on the card back')
        await pg.goto(U + '#/sheets')
        await rows_ready(pg)

    # ---- Cards from HSK 2 and the Wrong tag ----
    await pg.goto(U + '#/cards?sheet=hsk:2')
    await pg.locator('.qk-count').wait_for(timeout=15000)
    total = int(re.search(r'/ (\d+)', await pg.locator('.qk-count').inner_text()).group(1))
    check(total == 200, f'Cards from HSK 2: deck of {total}')
    await pg.get_by_role('button', name='Cards settings').click()
    dlg = pg.get_by_role('dialog', name='Cards settings')
    await dlg.get_by_role('group', name='Study').get_by_role('button', name=re.compile('^Pinyin from')).click()
    await dlg.get_by_role('button', name='Close', exact=True).click()
    await dlg.wait_for(state='hidden')
    inp = pg.get_by_label('Type the pinyin')
    await inp.fill('zzz')
    await inp.press('Enter')
    await pg.locator('.qk-verdict').wait_for()
    check((await pg.locator('.qk-verdict').inner_text()).strip() == 'Wrong', 'a wrong answer says Wrong')
    await pg.get_by_role('button', name='Close', exact=True).first.click()
    await pg.wait_for_function("() => location.hash === '#/sheets'", timeout=5000)
    await tab(pg, 'hsk:2')
    await rows_ready(pg)
    tag = pg.locator('.main:visible .hs-x')
    await tag.first.wait_for(timeout=5000)
    check(await tag.count() == 1, 'the Wrong tag is on the HSK 2 row')
    await tag.first.click()
    await expect(tag).to_have_count(0, timeout=5000)
    check(True, 'tapping the Wrong tag clears it')

    # ---- Review these: grade a fresh word ----
    await tab(pg, 'hsk:1')
    await rows_ready(pg)
    await pg.goto(U + '#/settings/advanced')
    before = await reviews_count(pg)
    await pg.goto(U + '#/sheets')
    await rows_ready(pg)
    await pg.get_by_role('button', name='More actions').click()
    await pg.get_by_role('menuitem', name='Review these').click()
    await pg.wait_for_function("() => location.hash.startsWith('#/review')", timeout=5000)
    check('fresh=' in pg.url, 'Review these carries the fresh words (&fresh=)')
    await pg.get_by_text('New word', exact=True).wait_for(timeout=10000)
    await pg.wait_for_timeout(1500)  # the first tap right after the card mounts is ignored
    await pg.get_by_role('button', name=re.compile('^Good')).click()
    await pg.wait_for_timeout(1500)
    await pg.goto(U + '#/settings/advanced')
    after = await reviews_count(pg)
    check(after == before + 1, f'Settings › Advanced: reviews on this device {before} -> {after}')
    await pg.goto(U + '#/today')
    await pg.get_by_role('heading', name='Today').first.wait_for()
    check(True, 'Today opens after a review')

    if phone:
        await pg.goto(U + '#/sheets')
        await rows_ready(pg)
        check(await pg.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'iPhone: no sideways scroll on Sheets')
        size = await pg.get_by_label('Search HSK 1').evaluate('e => parseFloat(getComputedStyle(e).fontSize)')
        check(size >= 16, f'iPhone: search field font {size}px (>= 16)')
        box = await pg.locator('[data-tab="hsk:1"]').bounding_box()
        check(box['height'] >= 44, f'iPhone: tab is {box["height"]:.0f}px tall')

    # ---- 7 taps on About turn the workbook on ----
    await pg.goto(U + '#/settings/advanced')
    ver = pg.locator('#about-version *').first
    await ver.wait_for()
    for _ in range(6):
        await ver.click()
    check(not dialogs, 'six taps ask nothing')
    check(await pg.evaluate("localStorage.getItem('hz.wb')") in (None, 'false'), 'switch still off after six taps')
    await ver.click()
    await pg.wait_for_timeout(1500)
    check(len(dialogs) == 1, f'the seventh tap asks to confirm ({dialogs[:1]})')
    await pg.wait_for_function("() => localStorage.getItem('hz.wb') === 'true'", timeout=5000)
    await pg.goto(U + '#/sheets')
    await pg.get_by_role('link', name='Grammar').first.wait_for(timeout=10000)
    check(True, 'after the switch the Grammar tab shows')
    await pg.goto(U + '#/settings')
    await pg.locator('#words-src').wait_for(timeout=10000)
    check(True, '#words-src shows in Settings')
    await pg.goto(U + '#/settings/advanced')
    await pg.locator('#sync').wait_for(timeout=10000)
    check(True, '#sync shows in Advanced')

    # ---- a green workbook word is Mastered on its HSK row ----
    await pg.goto(U + '#/settings')
    await pg.locator('input[type=file][accept*=xlsx]').first.set_input_files(XLSX)
    await pg.goto(U + '#/sheets')
    await pg.get_by_role('tab', name='HSK五级').wait_for(timeout=15000)
    await tab(pg, 'hsk:1')
    s = pg.get_by_label('Search HSK 1')
    await s.fill('你好')
    await expect(pg.locator('.main:visible .ql-row')).to_have_count(1, timeout=5000)
    check(await pg.locator('.main:visible .ql-row button.status-chip').get_attribute('aria-label') == 'Status: Mastered',
          'linked row: a green 你好 in the workbook shows Mastered on HSK 1')
    await pg.get_by_role('button', name='你好', exact=True).first.click()
    await pg.locator('.wp-hsk').first.wait_for(timeout=10000)
    check(await pg.locator('.hx').count() == 0, 'linked word: no HSK example block')

    check(not errs, 'no page errors' + (f': {errs[:2]}' if errs else ''))
    await b.close()


async def reviews_count(pg):
    row = pg.locator('.main:visible').filter(has_text='Reviews on this device').last
    t = await row.inner_text()
    return int(re.search(r'Reviews on this device\s*(\d+)', t).group(1))


async def main():
    async with async_playwright() as p:
        await run(p, 'desktop 1280', {'viewport': {'width': 1280, 'height': 860}}, False)
        await run(p, 'iPhone 13', dict(p.devices['iPhone 13']), True)
    print('PASS' if not fail else f'{len(fail)} FAILED')
    sys.exit(1 if fail else 0)


asyncio.run(main())
