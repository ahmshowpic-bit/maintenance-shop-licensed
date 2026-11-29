# Enter in EVERY step of both wizards, in every focus state (page body, dialog background, chip, field, textarea). Real Chromium + demo API.
# Run: E2E_SCRIPT=wizard-focus.e2e.py bash frontend/e2e/run.sh
import json, re, urllib.error, urllib.request
from playwright.sync_api import sync_playwright, expect

API = 'http://127.0.0.1:4111/api'; TOKEN = 'dev-session-token-0123456789'
def api(path):
    req = urllib.request.Request(API + path, headers={'Authorization': 'Bearer ' + TOKEN})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
def n_repairs(): return len(api('/repairs')['data'])
def n_items(): return len(api('/inventory/items')['data'])
passed = []; problems = []
def ok(n): passed.append(n); print('  ✓', n)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') and 'Failed to load resource' not in m.text and 'AudioContext' not in m.text else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    counter = lambda: page.get_by_test_id('wizard-counter')
    def focus_state(state):
        if state == 'body': page.evaluate('document.activeElement && document.activeElement.blur()')              # focus really on <body>
        elif state == 'background': page.get_by_text('استلام جهاز جديد').first.click() if False else page.locator('[role=dialog] header').first.click()

    # ------------------------------------------------------------------ receive wizard
    page.goto('http://localhost:5173/#/repairs'); expect(page.get_by_text('DV-0006').first).to_be_visible()
    seq = [0]
    def open_receive(upto):
        seq[0] += 1; page.keyboard.press('F3'); expect(counter()).to_have_text('1 من 6')
        ph = f'0109{seq[0]:07d}'
        steps = [lambda: page.get_by_label('رقم الهاتف').fill(ph), lambda: page.get_by_label(re.compile('^اسم العميل')).fill('عميل فوكس'),
                 lambda: page.get_by_label('موديل الجهاز').fill('A15'), lambda: page.get_by_label('العطل').fill('شاشة مكسورة'), lambda: page.get_by_label('مبلغ العربون (ج.م)').fill('10')]
        for i in range(upto):
            steps[i](); page.get_by_test_id('wizard-next').click(); expect(counter()).to_have_text(f'{i + 2} من 6')
        if upto < 5: steps[upto]()
    field_of = {0: 'رقم الهاتف', 1: None, 2: 'موديل الجهاز', 3: 'العطل', 4: 'مبلغ العربون (ج.م)'}
    print('\n[R] receive wizard: Enter = Next on steps 1-5, for every focus state')
    for t in range(5):
        states = ['body', 'background', 'field'] + (['chip'] if t == 3 else [])
        for st in states:
            open_receive(t)
            if st == 'field':
                (page.get_by_label(re.compile('^اسم العميل')) if t == 1 else page.get_by_label(field_of[t])).focus()
            elif st == 'chip':
                c = page.get_by_role('button', name='بطارية', exact=True).first; c.focus()
            else: focus_state(st)
            page.keyboard.press('Enter'); expect(counter()).to_have_text(f'{t + 2} من 6'); print(f'    step {t + 1}, focus={st}: Enter -> step {t + 2}')
            page.keyboard.press('Escape'); expect(counter()).to_have_count(0)
    # chips: Space toggles, Enter never toggles
    open_receive(3); c = page.get_by_role('button', name='بطارية', exact=True).first; c.focus(); c.press('Space')
    expect(c).to_have_attribute('aria-pressed', 'true'); expect(counter()).to_have_text('4 من 6')
    c.press('Enter'); expect(counter()).to_have_text('5 من 6'); page.get_by_test_id('wizard-back').click()
    expect(page.get_by_role('button', name='بطارية', exact=True).first).to_have_attribute('aria-pressed', 'true')       # Enter did not toggle it back
    page.keyboard.press('Escape')
    # last step: Enter from the body saves exactly once
    n0 = n_repairs(); open_receive(5); expect(counter()).to_have_text('6 من 6'); focus_state('body')
    page.keyboard.press('Enter'); page.keyboard.press('Enter'); expect(page.get_by_text(re.compile('تم تسجيل استلام الجهاز'))).to_be_visible(); page.wait_for_timeout(700)
    assert n_repairs() == n0 + 1, (n_repairs(), n0)
    ok('receive wizard: Enter = Next on every step from body / background / field / chip; Space toggles chips, Enter on a chip = Next; last step from body saves once')
    page.get_by_role('button', name=re.compile('^تمام')).click(); page.wait_for_timeout(400); page.keyboard.press('Escape'); page.wait_for_timeout(400)

    # ------------------------------------------------------------------ item wizard
    page.goto('http://localhost:5173/#/inventory'); expect(page.get_by_text('Samsung A12 بطارية').first).to_be_visible()
    k = [0]
    def open_item(upto, cat='بطارية'):
        k[0] += 1; page.keyboard.press('F4'); expect(counter()).to_have_text('1 من 5')
        page.get_by_role('radio', name=cat, exact=True).click()
        if upto >= 1:
            page.get_by_test_id('wizard-next').click(); expect(counter()).to_have_text('2 من 5'); page.get_by_label(re.compile('^اسم الصنف')).fill(f'صنف فوكس {k[0]} {cat}')
        if upto >= 2:
            page.get_by_test_id('wizard-next').click(); expect(counter()).to_have_text('3 من 5')
            page.get_by_label(re.compile('^سعر الجملة')).fill('10'); page.get_by_label(re.compile('^سعر البيع')).fill('20'); page.get_by_label('الكمية الموجودة الآن').fill('1')
        if upto >= 3: page.get_by_test_id('wizard-next').click(); expect(counter()).to_have_text('4 من 5')
        if upto >= 4: page.get_by_test_id('wizard-next').click(); expect(counter()).to_have_text('5 من 5')
    print('\n[I] item wizard: Enter = Next on every step, for every focus state')
    for t in range(4):
        sts = ['body', 'background', 'field'] + (['chip'] if t == 0 else [])
        for st in sts:
            open_item(t)
            if st == 'field': page.get_by_label(re.compile('^اسم الصنف' if t == 1 else '^سعر الجملة')).focus() if t in (1, 2) else None
            elif st == 'chip': page.get_by_role('radio', name='بطارية', exact=True).focus()
            elif t == 3 and st == 'field': pass
            else: focus_state(st)
            if t == 2 and st == 'field': page.get_by_label('الكمية الموجودة الآن').focus()
            if t == 2 and st == 'field': page.keyboard.press('Enter'); expect(counter()).to_have_text('4 من 5'); print(f'    step 3, focus=last field: Enter -> step 4'); page.keyboard.press('Escape'); continue
            if t == 1 and st == 'field': page.keyboard.press('Enter'); expect(counter()).to_have_text('3 من 5'); print('    step 2, focus=name: Enter -> step 3'); page.keyboard.press('Escape'); continue
            if t == 0 or t == 3 or st != 'field':
                page.keyboard.press('Enter'); expect(counter()).to_have_text(f'{t + 2} من 5'); print(f'    step {t + 1}, focus={st}: Enter -> step {t + 2}')
            page.keyboard.press('Escape'); expect(counter()).to_have_count(0)
    # step 4 in detail (non-screen category): empty models box, text in models box, condition chip, min / code fields, notes textarea
    open_item(3); expect(counter()).to_have_text('4 من 5')
    mb = page.get_by_label('الموديلات المتوافقة'); mb.focus(); mb.press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click(); expect(counter()).to_have_text('4 من 5')
    mb.fill('K9'); mb.press('Enter'); expect(counter()).to_have_text('4 من 5'); expect(page.get_by_text('K9', exact=True)).to_have_count(1); expect(mb).to_have_value('')
    mb.press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click()
    cond = page.get_by_role('radio', name='مستعملة', exact=True); cond.focus(); cond.press('Space'); expect(cond).to_have_attribute('aria-checked', 'true'); expect(counter()).to_have_text('4 من 5')
    cond.press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click()
    expect(page.get_by_role('radio', name='مستعملة', exact=True)).to_have_attribute('aria-checked', 'true')
    page.get_by_label('الحد الأدنى للتنبيه').press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click()
    page.get_by_label('الكود الداخلي').press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click()
    ta = page.get_by_label('ملاحظات'); ta.fill('a'); ta.press('Enter'); expect(counter()).to_have_text('4 من 5'); assert ta.input_value() == 'a\n'
    # suggestion chip (model suggestion) is a chip too; screen category: screen type + frame chips
    page.keyboard.press('Escape'); expect(counter()).to_have_count(0)
    open_item(3, 'شاشة'); expect(counter()).to_have_text('4 من 5')
    st_chip = page.get_by_role('radiogroup', name='نوع الشاشة').get_by_role('radio').first; st_chip.focus(); st_chip.press('Space'); expect(st_chip).to_have_attribute('aria-checked', 'true')
    st_chip.press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click()
    fr = page.get_by_role('radiogroup', name='الإطار').get_by_role('radio').first; fr.focus(); fr.press('Enter'); expect(counter()).to_have_text('5 من 5'); page.get_by_test_id('wizard-back').click()
    expect(page.get_by_role('radiogroup', name='نوع الشاشة').get_by_role('radio').first).to_have_attribute('aria-checked', 'true')
    page.keyboard.press('Escape')
    # last step from the body saves one item, twice-pressed
    n0 = n_items(); open_item(4); focus_state('body'); page.keyboard.press('Enter'); page.keyboard.press('Enter')
    expect(page.get_by_text(re.compile('تمت إضافة'))).to_be_visible(); page.wait_for_timeout(700); assert n_items() == n0 + 1, (n_items(), n0)
    ok('item wizard: Enter = Next on every step from body / background / field / chip; empty models box = Next, with text = adds a model; chips (Space toggles, Enter = Next); notes textarea = new line; last step from body saves once')
    b.close()
    print('\nproblems:', problems or 'none'); assert not problems, problems
print(f'\nALL PASSED ({len(passed)} groups)')
