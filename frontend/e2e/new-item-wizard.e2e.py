# Browser scenario for the new-item wizard (real Chromium, real demo API). Run: E2E_SCRIPT=new-item-wizard.e2e.py bash frontend/e2e/run.sh
import json, os, re, urllib.error, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright, expect

SHOTS = os.environ.get('E2E_SHOTS', '/tmp')
os.makedirs(SHOTS, exist_ok=True)
API = 'http://127.0.0.1:4111/api'
TOKEN = 'dev-session-token-0123456789'
def api(path):
    req = urllib.request.Request(API + path, headers={'Authorization': 'Bearer ' + TOKEN})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
def find(q): return api('/inventory/items/search?q=' + urllib.parse.quote(q) + '&limit=50')['data']
def total(): return len(api('/inventory/items')['data'])

passed = []
def ok(n): passed.append(n); print('  ✓', n)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') and 'Failed to load resource' not in m.text and 'AudioContext' not in m.text else None)
    page.on('response', lambda r: problems.append(f'HTTP 404 {r.url}') if r.status == 404 and not r.url.endswith('/license/status') else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/inventory')
    expect(page.get_by_text('Samsung A12 بطارية').first).to_be_visible()
    counter = lambda: page.get_by_test_id('wizard-counter')
    nxt = lambda: page.get_by_test_id('wizard-next')

    print('\n[A] F4 opens the wizard; category is required (Next disabled with the reason)')
    page.keyboard.press('F4')
    expect(counter()).to_have_text('1 من 5')
    expect(nxt()).to_be_disabled()
    expect(page.get_by_test_id('blocked-note')).to_have_text('اختر التصنيف للمتابعة')
    page.screenshot(path=SHOTS + '/i1_category.png')
    page.get_by_role('radio', name='بطارية').click()
    expect(nxt()).to_be_enabled()
    ok('F4 opens the wizard at 1 من 5; Next disabled + reason until a category is picked')

    print('\n[B] company + name: duplicate warning, Enter goes on')
    nxt().click()
    expect(counter()).to_have_text('2 من 5')
    page.get_by_label('الشركة', exact=True).select_option('SAMSUNG')
    expect(nxt()).to_be_disabled()
    expect(page.get_by_test_id('blocked-note')).to_have_text('اكتب اسم الصنف للمتابعة')
    page.get_by_label(re.compile('^اسم الصنف')).fill('Samsung A12 بطارية')
    expect(page.get_by_role('alert').filter(has_text='موجود بالفعل')).to_be_visible()
    page.screenshot(path=SHOTS + '/i2_duplicate.png')
    expect(nxt()).to_be_enabled()
    page.get_by_label(re.compile('^اسم الصنف')).fill('Samsung A99 بطارية')
    expect(page.get_by_role('alert').filter(has_text='موجود بالفعل')).to_have_count(0)
    page.get_by_label(re.compile('^اسم الصنف')).press('Enter')
    expect(counter()).to_have_text('3 من 5')
    ok('same company+category+name warns but does not block; changing the name clears it; Enter moves to prices')

    print('\n[C] prices: both required, Arabic digits, Enter walks the fields, live profit bar')
    expect(nxt()).to_be_disabled()
    expect(page.get_by_test_id('blocked-note')).to_have_text('اكتب سعر الجملة للمتابعة')
    page.get_by_label(re.compile('^سعر الجملة')).fill('٢٠٠')
    expect(page.get_by_test_id('blocked-note')).to_have_text('اكتب سعر البيع للمتابعة')
    page.get_by_label(re.compile('^سعر الجملة')).press('Enter')
    expect(counter()).to_have_text('3 من 5')
    page.get_by_label(re.compile('^سعر البيع')).fill('150')
    expect(page.get_by_test_id('profit-bar')).to_contain_text('خسارة')
    page.get_by_role('button', name='50%').click()
    expect(page.get_by_label(re.compile('^سعر البيع'))).to_have_value('300')
    expect(page.get_by_test_id('profit-bar')).to_contain_text('ربح')
    page.screenshot(path=SHOTS + '/i3_prices.png')
    page.get_by_label(re.compile('^سعر البيع')).press('Enter')
    expect(counter()).to_have_text('3 من 5')
    page.get_by_label('الكمية الموجودة الآن').fill('1.5')
    expect(page.get_by_test_id('blocked-note')).to_have_text('الكمية الموجودة لازم تكون عدد صحيح')
    page.get_by_label('الكمية الموجودة الآن').fill('٤')
    page.get_by_label('الكمية الموجودة الآن').press('Enter')
    expect(counter()).to_have_text('4 من 5')
    ok('wholesale/sale required with reasons; loss (red) then +50% margin -> 300 (green); fractional opening qty blocked; Arabic digits; Enter walks cost>sale>qty>next step')

    print('\n[D] extra details: models by Enter, no duplicates, Ctrl+Enter ignored, skip, review, save')
    m = page.get_by_label('الموديلات المتوافقة')
    m.fill('A99'); m.press('Enter')
    m.fill('a99'); m.press('Enter')
    m.fill('Note 9')
    expect(page.get_by_text('A99', exact=True)).to_have_count(1)
    page.screenshot(path=SHOTS + '/i4_extra.png')
    m.press('Control+Enter')
    expect(counter()).to_have_text('4 من 5')
    page.get_by_test_id('wizard-skip').click()
    expect(counter()).to_have_text('5 من 5')
    expect(nxt()).to_have_text('إضافة الصنف')
    review = page.get_by_label('ملخص الصنف')
    for t in ['بطارية', 'SAMSUNG', 'Samsung A99 بطارية', 'A99 ، Note 9']:
        expect(review).to_contain_text(t)
    page.screenshot(path=SHOTS + '/i5_review.png')
    n0 = total()
    page.get_by_test_id('wizard-back').click()
    expect(counter()).to_have_text('4 من 5')
    page.get_by_test_id('wizard-skip').click()
    page.keyboard.press('Control+Enter')
    expect(page.get_by_text('تمت إضافة «Samsung A99 بطارية»')).to_be_visible()
    assert total() == n0 + 1
    it = next(i for i in find('A99') if i['name'] == 'Samsung A99 بطارية')
    assert (it['purchasePrice'], it['sellPrice'], it['quantity'], it['brand']) == (20000, 30000, 4, 'SAMSUNG'), it
    full = api(f"/inventory/items/{it['id']}")['data']
    assert sorted(m['name'] for m in full['compatibleModels']) == ['A99', 'Note 9'], full['compatibleModels']
    ok('model typed but not yet confirmed still saved; duplicate (A99/a99) ignored; Ctrl+Enter ignored before review; saved: cost 200, sale 300, qty 4, SAMSUNG, 2 models')

    print('\n[E] suggested name, classic form and back, cancel')
    page.keyboard.press('F4')
    page.get_by_role('radio', name='شاشة').click(); nxt().click()
    page.get_by_label('الشركة', exact=True).select_option('SAMSUNG')
    chip = page.get_by_label('اقتراح الاسم').get_by_role('button')
    expect(chip).to_contain_text('SAMSUNG شاشة')
    chip.click()
    expect(page.get_by_label(re.compile('^اسم الصنف'))).to_have_value('SAMSUNG شاشة')
    page.get_by_role('button', name='النموذج القديم').click()
    expect(page.get_by_label('اسم الصنف')).to_be_visible()
    expect(counter()).to_have_count(0)
    page.screenshot(path=SHOTS + '/i6_classic.png')
    page.get_by_role('button', name='المعالج خطوة بخطوة').click()
    expect(counter()).to_have_text('1 من 5')
    page.get_by_test_id('wizard-cancel').click()
    assert total() == n0 + 1
    ok('company+category suggestion fills the name; classic form reachable and back; cancel saves nothing')

    print('\n[F] a screen category shows the screen-only details')
    page.keyboard.press('F4')
    page.get_by_role('radio', name='شاشة').click(); nxt().click()
    page.get_by_label(re.compile('^اسم الصنف')).fill('شاشة اختبار'); nxt().click()
    page.get_by_label(re.compile('^سعر الجملة')).fill('100'); page.get_by_label(re.compile('^سعر البيع')).fill('200'); nxt().click()
    expect(counter()).to_have_text('4 من 5')
    expect(page.get_by_role('radiogroup', name='نوع الشاشة')).to_be_visible()
    page.get_by_role('radio', name='OLED', exact=True).click()
    page.screenshot(path=SHOTS + '/i7_screen_extra.png')
    page.get_by_test_id('wizard-cancel').click()
    ok('screen category: type/frame choices appear in the extra details step')

    print('\n[G] keyboard only: Enter = Next / save once; the model box and the chips keep their own Enter')
    n1 = total()
    page.keyboard.press('F4')
    chip = page.get_by_role('radio', name='بطارية'); chip.focus(); chip.press('Enter')      # nothing chosen yet: Enter on a chip is Next, blocked like the button (category is required)
    expect(counter()).to_have_text('1 من 5')
    chip.press('Space'); expect(chip).to_have_attribute('aria-checked', 'true'); expect(counter()).to_have_text('1 من 5')   # Space chooses it
    chip.press('Enter'); expect(counter()).to_have_text('2 من 5'); page.get_by_test_id('wizard-back').click(); expect(counter()).to_have_text('1 من 5')
    nxt().click()
    page.get_by_label(re.compile('^اسم الصنف')).press('Enter')                                # empty name: blocked like the button
    expect(counter()).to_have_text('2 من 5')
    page.get_by_label(re.compile('^اسم الصنف')).fill('بطارية كيبورد'); page.get_by_label(re.compile('^اسم الصنف')).press('Enter')
    expect(counter()).to_have_text('3 من 5')
    page.get_by_label(re.compile('^سعر الجملة')).press('Enter')                               # cost empty: Enter walks to the sale field...
    page.get_by_label(re.compile('^سعر البيع')).press('Enter')
    page.get_by_label('الكمية الموجودة الآن').press('Enter')                                  # ...but Next is blocked (prices missing)
    expect(counter()).to_have_text('3 من 5')
    page.get_by_label(re.compile('^سعر الجملة')).fill('10'); page.get_by_label(re.compile('^سعر البيع')).fill('20')
    page.get_by_label('الكمية الموجودة الآن').press('Enter')
    expect(counter()).to_have_text('4 من 5')
    mb = page.get_by_label('الموديلات المتوافقة'); mb.fill('K1'); mb.press('Enter')           # own Enter: adds the model, does not move
    expect(counter()).to_have_text('4 من 5'); expect(page.get_by_text('K1', exact=True)).to_have_count(1)
    page.get_by_label('الحد الأدنى للتنبيه').press('Enter')                                   # step 4 is all optional: Enter = Next from any field
    expect(counter()).to_have_text('5 من 5')
    page.keyboard.press('Enter'); page.keyboard.press('Enter')                                # focus is on the save button: two quick Enters = ONE item
    expect(page.get_by_text('تمت إضافة «بطارية كيبورد»')).to_be_visible()
    page.wait_for_timeout(800)
    assert total() == n1 + 1, (total(), n1)
    it = next(i for i in find('بطارية كيبورد') if i['name'] == 'بطارية كيبورد'); assert (it['purchasePrice'], it['sellPrice']) == (1000, 2000), it
    ok('Enter on a chip stays; Enter blocked while the step is invalid; Enter walks the fields then Next; model box keeps its Enter; Enter on the last step saves exactly one item')

    print('\n[I] Ctrl+S: does nothing before the last step, saves exactly one item on the last step')
    n2 = total()
    page.keyboard.press('F4')
    page.get_by_role('radio', name='بطارية').click(); nxt().click()
    page.keyboard.press('Control+s'); expect(counter()).to_have_text('2 من 5'); assert total() == n2   # early Ctrl+S: no save, no browser dialog
    page.get_by_label(re.compile('^اسم الصنف')).fill('بطارية سيف'); nxt().click()
    page.get_by_label(re.compile('^سعر الجملة')).fill('10'); page.get_by_label(re.compile('^سعر البيع')).fill('20'); page.get_by_label('الكمية الموجودة الآن').fill('1')
    nxt().click(); expect(counter()).to_have_text('4 من 5'); nxt().click(); expect(counter()).to_have_text('5 من 5')
    page.keyboard.press('Control+s'); page.keyboard.press('Control+s')
    expect(page.get_by_text('تمت إضافة «بطارية سيف»')).to_be_visible()
    page.wait_for_timeout(800)
    assert total() == n2 + 1, (total(), n2)
    ok('Ctrl+S: ignored before the last step; saves exactly one item on the last step (pressed twice)')

    print('\n[H] Esc closes the wizard (nothing saved)')
    nE = total()
    page.keyboard.press('F4')
    expect(counter()).to_have_text('1 من 5')
    page.keyboard.press('Escape')
    expect(counter()).to_have_count(0)
    assert total() == nE
    ok('Esc closes the wizard without saving')

    b.close()
    print('\nproblems:', problems or 'none')
    assert not problems, problems
print(f'\nALL PASSED ({len(passed)} groups)')
