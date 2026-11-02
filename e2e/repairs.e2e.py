# Browser end-to-end scenario for the repairs section (real Chromium, real API, real encrypted DB).
# Run through `npm run e2e` (frontend/e2e/run.sh starts the demo API + Vite for it). Needs: pip install playwright && playwright install chromium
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
def stock(name):
    return next(i for i in api('/inventory/items/search?q=' + urllib.parse.quote(name) + '&limit=50')['data'] if i['name'] == name)['quantity']
def repair(i): return api(f'/repairs/{i}')['data']

passed = []
def ok(name): passed.append(name); print('  ✓', name)

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/repairs')
    expect(page.locator('tbody tr')).to_have_count(6)

    print('\n[A] search + filters')
    page.get_by_label('بحث في العمليات').fill('منى')
    expect(page.locator('tbody tr')).to_have_count(1)
    page.get_by_label('بحث في العمليات').fill('a15')
    expect(page.locator('tbody tr')).to_have_count(1)
    page.get_by_role('button', name='مسح الفلاتر').click()
    expect(page.locator('tbody tr')).to_have_count(6)
    page.get_by_role('button', name=re.compile('^جاهز')).click()
    expect(page.locator('tbody tr')).to_have_count(2)
    page.get_by_role('button', name=re.compile('^متبقي عند العملاء')).click()
    expect(page.locator('tbody tr')).to_have_count(2)
    page.get_by_role('button', name='مسح الفلاتر').click()
    expect(page.locator('tbody tr')).to_have_count(6)
    page.get_by_label('بحث في العمليات').fill('zzzz-لا-يوجد')
    expect(page.get_by_text('لا توجد عمليات مطابقة')).to_be_visible()
    page.get_by_role('button', name='مسح الفلاتر').click()
    expect(page.locator('tbody tr')).to_have_count(6)
    ok('text search (customer name, model ignoring case), status card, owing card, clear, empty state')

    print('\n[B] new repair + part search')
    page.get_by_role('button', name='عملية صيانة جديدة').click()
    dlg = page.get_by_role('dialog')
    dlg.get_by_label('اسم العميل').fill('عميل اختبار')
    dlg.get_by_label('رقم الهاتف').fill('01077776666')
    dlg.get_by_label('موديل الجهاز').fill('Samsung A12')
    dlg.get_by_label('العطل').fill('الشاشة مكسورة')
    box = dlg.get_by_role('combobox', name='بحث عن قطعة')
    box.click()
    expect(dlg.get_by_role('option').first).to_be_visible()
    box.fill('a12 شاشة')
    expect(dlg.get_by_role('option').first).to_contain_text('Samsung A12 شاشة')
    page.screenshot(path=SHOTS + '/02_picker.png')
    dlg.get_by_role('option').first.click()
    expect(dlg.get_by_label('القطع المستخدمة').get_by_text('Samsung A12 شاشة')).to_be_visible()
    dlg.get_by_label('أجرة اليد (ج.م)').fill('50')
    dlg.get_by_label('خصم للعميل (ج.م)').fill('10')
    dlg.get_by_label('المدفوع الآن (ج.م)').fill('100')
    expect(dlg.get_by_test_id('total')).to_have_text('690 ج.م')
    expect(dlg.get_by_test_id('remaining')).to_have_text('590 ج.م')
    page.screenshot(path=SHOTS + '/03_new_repair.png')
    screen0 = stock('Samsung A12 شاشة')
    dlg.get_by_role('button', name='حفظ العملية').click()
    expect(page.get_by_text('تم إنشاء العملية DV-0007')).to_be_visible()
    expect(page.get_by_role('dialog').get_by_text('DV-0007').first).to_be_visible()
    assert stock('Samsung A12 شاشة') == screen0 - 1
    d = repair(7)
    assert (d['repair']['total'], d['repair']['paidTotal']) == (69000, 10000), d['repair']
    assert d['ledger'] == {'capital': 10000, 'profit': 0}, d['ledger']
    assert d['customer']['name'] == 'عميل اختبار'
    ok('best match first; live totals (650+50-10=690, remaining 590); saved as DV-0007; stock -1; capital +100; details opened')

    print('\n[C] details: status / payments / parts / pricing / info')
    dlg = page.get_by_role('dialog').first
    status = dlg.get_by_role('group', name='حالة الجهاز')
    summary = dlg.get_by_label('الملخص المالي')
    status.get_by_role('button', name='جاهز').click()
    expect(status.get_by_role('button', name='جاهز')).to_have_attribute('aria-pressed', 'true')
    assert repair(7)['repair']['status'] == 'ready'
    dlg.get_by_label('مبلغ الدفعة (ج.م)').fill('90')
    dlg.get_by_role('button', name='تسجيل دفعة').click()
    expect(summary).to_contain_text('500 ج.م')
    assert repair(7)['ledger'] == {'capital': 19000, 'profit': 0}
    dlg.get_by_role('button', name=re.compile('^سداد كامل المتبقي')).click()
    dlg.get_by_role('button', name='تسجيل دفعة').click()
    expect(dlg.get_by_text('العملية مسدّدة بالكامل')).to_be_visible()
    assert repair(7)['ledger'] == {'capital': 38000, 'profit': 31000}, repair(7)['ledger']     # cost 380 → capital; the rest is profit
    page.screenshot(path=SHOTS + '/04_details.png')
    ok('status persisted; partial payment; "pay all remaining"; capital=380 cost, profit=310 after full payment')

    dlg.get_by_role('button', name='حذف الدفعة').last.click()
    dlg.get_by_role('button', name='تأكيد الحذف').click()
    expect(summary).to_contain_text('500 ج.م')
    assert repair(7)['ledger'] == {'capital': 19000, 'profit': 0}
    ok('deleting a payment re-balances capital/profit')

    pb = dlg.get_by_role('combobox', name='بحث عن قطعة')
    pb.fill('a12 بطارية')
    dlg.get_by_role('option').first.click()
    dlg.get_by_role('group', name='إضافة قطعة').get_by_role('button', name='إضافة للعملية').click()
    expect(summary).to_contain_text('970 ج.م')
    assert (repair(7)['repair']['total'], stock('Samsung A12 بطارية')) == (97000, 4)
    dlg.get_by_role('button', name='إزالة Samsung A12 بطارية').click()
    dlg.get_by_role('button', name='تأكيد الإزالة').click()
    expect(summary).to_contain_text('690 ج.م')
    assert (repair(7)['repair']['total'], stock('Samsung A12 بطارية')) == (69000, 5)
    ok('add part to existing repair (stock -1, total +280); remove with "back to stock" (stock +1, total back)')

    dlg.get_by_label('أو حدّد السعر النهائي المتفق عليه').fill('100')
    dlg.get_by_role('button', name='احسب الخصم').click()
    expect(dlg.get_by_role('alert').filter(has_text='أقل من المدفوع')).to_be_visible()
    expect(dlg.get_by_role('button', name='حفظ التسعير')).to_be_disabled()
    dlg.get_by_label('أو حدّد السعر النهائي المتفق عليه').fill('550')
    dlg.get_by_role('button', name='احسب الخصم').click()
    expect(dlg.get_by_test_id('pricing-total')).to_have_text('550 ج.م')
    dlg.get_by_role('button', name='حفظ التسعير').click()
    expect(summary).to_contain_text('550 ج.م')
    r = repair(7)['repair']; assert (r['total'], r['discount']) == (55000, 15000), r
    ok('final-price shortcut computes the discount; refuses a total below what was paid; saved total 550')

    status.get_by_role('button', name='تم التسليم').click()
    expect(page.get_by_text(re.compile('ويتبقى على العميل 360'))).to_be_visible()
    assert repair(7)['repair']['deliveredAt'] is not None
    ok('delivered with a balance → warning toast "ويتبقى على العميل 360 ج.م"')

    dlg.get_by_role('button', name='تعديل', exact=True).click()
    dlg.get_by_label('العطل').fill('الشاشة مكسورة + البصمة')
    dlg.get_by_role('button', name='حفظ', exact=True).click()
    expect(dlg.get_by_text('الشاشة مكسورة + البصمة')).to_be_visible()
    assert repair(7)['repair']['problem'] == 'الشاشة مكسورة + البصمة'
    ok('edit device info')

    print('\n[D] delete with both options')
    dlg.get_by_role('button', name='حذف العملية').click()
    page.screenshot(path=SHOTS + '/05_delete.png')
    expect(page.get_by_role('dialog', name='حذف العملية DV-0007')).to_be_visible()
    dd = page.get_by_role('dialog', name='حذف العملية DV-0007')
    assert dd.get_by_role('checkbox').nth(0).is_checked() and dd.get_by_role('checkbox').nth(1).is_checked()
    dd.get_by_role('button', name='حذف نهائياً').click()
    expect(page.get_by_text('تم حذف العملية DV-0007')).to_be_visible()
    expect(page.locator('tbody tr')).to_have_count(6)
    assert api('/repairs/7')['error']['code'] == 'NOT_FOUND'
    assert stock('Samsung A12 شاشة') == screen0
    assert 'open=' not in page.url
    ok('deleted: back to 6 rows, 404 from API, screen returned to stock, dialogs closed')

    print('\n[E] guards + keyboard + deep link')
    page.get_by_role('button', name='عملية صيانة جديدة').click()
    dlg = page.get_by_role('dialog')
    box = dlg.get_by_role('combobox', name='بحث عن قطعة')
    box.fill('redmi 9')
    out = dlg.get_by_role('option').filter(has_text='REDMI 9 بطارية')
    expect(out).to_have_attribute('aria-disabled', 'true')
    out.click(force=True)
    expect(dlg.get_by_text('لم تُضف أي قطعة بعد')).to_be_visible()
    box.fill('a13'); box.press('ArrowDown'); box.press('Enter')
    expect(dlg.get_by_label('القطع المستخدمة').get_by_text('Samsung A13 شاشة')).to_be_visible()
    dlg.get_by_label('الكمية — Samsung A13 شاشة').fill('3')
    dlg.get_by_label('اسم العميل').fill('عميل ثانٍ')
    dlg.get_by_role('button', name='حفظ العملية').click()
    expect(dlg.get_by_text('المتاح 1 فقط').first).to_be_visible()
    assert api('/repairs?pageSize=1')['meta']['total'] == 6
    dlg.get_by_label('أجرة اليد (ج.م)').fill('abc')
    expect(dlg.get_by_label('أجرة اليد (ج.م)')).to_have_attribute('aria-invalid', 'true')
    page.keyboard.press('Escape')
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)
    ok('out-of-stock part not selectable; keyboard (↓ Enter) picks; qty above stock blocked with message, nothing saved; bad amount flagged; Esc closes')

    page.goto('http://localhost:5173/#/repairs?open=1')
    expect(page.get_by_role('dialog').get_by_text('DV-0001').first).to_be_visible()
    expect(page.get_by_role('dialog').get_by_text('أحمد علي').first).to_be_visible()
    ok('deep link ?open=1 opens the repair directly')

    page.goto('http://localhost:5173/#/repairs')
    page.get_by_role('button', name='فتح العملية DV-0004').click()
    expect(page.get_by_role('dialog').get_by_text('DV-0004').first).to_be_visible()
    page.screenshot(path=SHOTS + '/06_details_full.png')

    print('\n[F] simplified new-repair form: no device type / status; the model follows the chosen part')
    page.goto('http://localhost:5173/#/repairs'); page.reload()                    # a fresh form (a cancelled draft is kept while the page stays open)
    page.get_by_role('button', name='عملية صيانة جديدة').click()
    dlg = page.get_by_role('dialog')
    expect(dlg.get_by_label('نوع الجهاز')).to_have_count(0)
    expect(dlg.get_by_label('حالة الجهاز')).to_have_count(0)
    expect(dlg.get_by_label('ملاحظات')).to_have_count(0)                         # notes sit behind "+ إضافة ملاحظة"
    dlg.get_by_label('اسم العميل').fill('عميل بسرعة')
    expect(dlg.get_by_label('موديل الجهاز')).to_have_value('')
    box = dlg.get_by_role('combobox', name='بحث عن قطعة')
    box.fill('a12 شاشة')
    dlg.get_by_role('option').first.click()
    expect(dlg.get_by_label('موديل الجهاز')).to_have_value('Samsung A12')         # part "Samsung A12 شاشة" in the category «شاشة» → model "Samsung A12" (the category word is dropped)
    page.screenshot(path=SHOTS + '/07_new_repair_simple.png')
    dlg.get_by_role('button', name='+ إضافة ملاحظة').click()
    expect(dlg.get_by_label('ملاحظات')).to_be_visible()
    dlg.get_by_label('موديل الجهاز').fill('Galaxy A12 (أزرق)')                    # typed by hand: choosing another part must not overwrite it
    box.fill('بطارية')
    first = dlg.get_by_role('option').first
    if first.count():
        first.click()
    expect(dlg.get_by_label('موديل الجهاز')).to_have_value('Galaxy A12 (أزرق)')
    dlg.get_by_role('button', name='حفظ العملية').click()
    expect(page.get_by_text('تم إنشاء العملية DV-0008')).to_be_visible()
    d = repair(8)['repair']
    assert d['status'] == 'in_repair', d
    assert d['deviceModel'] == 'Galaxy A12 (أزرق)', d
    assert d['deviceType'] == 'شاشة', d                                           # the kind follows the FIRST part
    ok('no type/status/notes fields; model auto-filled from the part, kept when typed; saved «قيد الإصلاح» with kind from the first part')

    print('\nconsole problems:', problems or 'none')
    assert not problems, problems
    print(f'\nALL {len(passed)} BROWSER GROUPS PASSED')
    b.close()
