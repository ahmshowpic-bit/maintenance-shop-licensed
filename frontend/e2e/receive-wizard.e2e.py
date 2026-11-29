# Browser scenario for the receive-device wizard (real Chromium, real demo API). Run: E2E_SCRIPT=receive-wizard.e2e.py bash frontend/e2e/run.sh
import json, os, re, urllib.error, urllib.request
from playwright.sync_api import sync_playwright, expect

SHOTS = os.environ.get('E2E_SHOTS', '/tmp')
os.makedirs(SHOTS, exist_ok=True)
API = 'http://127.0.0.1:4111/api'
TOKEN = 'dev-session-token-0123456789'
def api(path):
    req = urllib.request.Request(API + path, headers={'Authorization': 'Bearer ' + TOKEN})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
def repair(i): return api(f'/repairs/{i}')['data']
def count(): return len(api('/repairs')['data'])

passed = []
def ok(n): passed.append(n); print('  ✓', n)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') and 'Failed to load resource' not in m.text and 'AudioContext' not in m.text else None)
    # the dev API has no licence endpoint: its 404 is expected; any other failed request is a problem
    page.on('response', lambda r: problems.append(f'HTTP 404 {r.url}') if r.status == 404 and not r.url.endswith('/license/status') else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/repairs')
    expect(page.get_by_text('DV-0006').first).to_be_visible()
    n0 = count()
    dlg = lambda: page.get_by_role('dialog')
    counter = lambda: page.get_by_test_id('wizard-counter')

    print('\n[A] opens as the wizard by default (F3), step 1 of 6')
    page.keyboard.press('F3')
    expect(counter()).to_have_text('1 من 6')
    expect(page.get_by_label('رقم الهاتف')).to_be_visible()
    expect(page.get_by_test_id('wizard-back')).to_have_count(0)
    page.screenshot(path=SHOTS + '/w1_phone.png')
    ok('F3 opens the wizard, counter 1 من 6, no Back on step 1')

    print('\n[B] registered customer, number typed in Arabic digits, Enter moves on')
    page.get_by_label('رقم الهاتف').fill('٠١٠١٢٣٤٥٦٧٨')
    expect(page.get_by_text('أحمد علي').first).to_be_visible()
    page.screenshot(path=SHOTS + '/w2_registered.png')
    page.get_by_label('رقم الهاتف').press('Enter')
    expect(counter()).to_have_text('2 من 6')
    nm = page.get_by_label(re.compile('^اسم العميل'))
    expect(nm).to_have_value('أحمد علي')
    expect(nm).to_have_attribute('readonly', '')
    page.screenshot(path=SHOTS + '/w3_name_locked.png')
    nm.press('Enter')
    expect(counter()).to_have_text('3 من 6')
    ok('Arabic digits find the registered customer; name read-only; Enter advances')

    print('\n[C] Ctrl+Enter does NOT save before the last step; back works')
    page.get_by_label('موديل الجهاز').fill('Samsung A52')
    page.get_by_label('موديل الجهاز').press('Control+Enter')
    expect(counter()).to_have_text('3 من 6')
    assert count() == n0
    page.get_by_test_id('wizard-back').click()
    expect(counter()).to_have_text('2 من 6')
    page.get_by_test_id('wizard-next').click()
    expect(page.get_by_label('موديل الجهاز')).to_have_value('Samsung A52')
    page.get_by_test_id('wizard-next').click()
    expect(counter()).to_have_text('4 من 6')
    page.get_by_role('button', name='شاشة', exact=True).first.click()
    page.get_by_role('button', name='شاشة', exact=True).first.press('Control+Enter')
    expect(counter()).to_have_text('4 من 6')
    assert count() == n0
    page.screenshot(path=SHOTS + '/w4_problem.png')
    page.get_by_test_id('wizard-next').click()
    expect(counter()).to_have_text('5 من 6')
    page.get_by_label('مبلغ العربون (ج.م)').fill('٢٥٠')
    page.screenshot(path=SHOTS + '/w5_deposit.png')
    page.get_by_label('مبلغ العربون (ج.م)').press('Enter')
    expect(counter()).to_have_text('6 من 6')
    expect(page.get_by_test_id('wizard-next')).to_have_text('حفظ العملية')
    page.screenshot(path=SHOTS + '/w6_review.png')
    ok('Ctrl+Enter ignored on steps 3 and 4; Back keeps typed data; last step shows «حفظ العملية»')

    print('\n[D] Enter on the last step does not save; Ctrl+Enter does; deposit is stored on a price-0 repair')
    page.get_by_role('button', name='+ إضافة ملاحظة').click()
    ta = page.get_by_label('ملاحظات'); ta.fill('ملاحظة اختبار')
    ta.press('Enter')
    assert count() == n0
    ta.press('Control+Enter')
    expect(page.get_by_text(re.compile('تم تسجيل استلام الجهاز DV-0007'))).to_be_visible()
    assert count() == n0 + 1
    d = repair(7)
    r = d['repair']
    assert (r['total'], r['paidTotal'], r['status']) == (0, 25000, 'in_repair'), r
    assert d['customer']['name'] == 'أحمد علي' and r['deviceModel'] == 'Samsung A52' and r['problem'] == 'شاشة', d
    assert r['notes'] == 'ملاحظة اختبار', r
    assert d['ledger'] == {'capital': 0, 'profit': 25000}, d['ledger']
    expect(page.get_by_role('dialog').get_by_text('DV-0007').first).to_be_visible()
    page.screenshot(path=SHOTS + '/w7_saved_details.png')
    ok('saved DV-0007 linked to the existing customer, paidTotal 250, total 0, ledger profit 250, toast + the existing «تم استلام الجهاز» number dialog opened')
    page.get_by_role('button', name=re.compile('^تمام')).click(); page.wait_for_timeout(400); page.keyboard.press('Escape'); page.wait_for_timeout(400)   # closes the «تم استلام الجهاز» label dialog (existing flow)

    print('\n[E] new customer: empty name refused, "other customer?", skip deposit')
    page.get_by_role('button', name=re.compile('عملية صيانة جديدة')).first.click()
    expect(counter()).to_have_text('1 من 6')
    page.get_by_label('رقم الهاتف').fill('01066667777')
    expect(page.get_by_text(re.compile('غير مسجل|جديد')).first).to_be_visible()
    page.screenshot(path=SHOTS + '/w8_new_customer.png')
    page.get_by_label('رقم الهاتف').press('Enter')
    expect(counter()).to_have_text('2 من 6')
    page.get_by_test_id('wizard-next').click()
    expect(counter()).to_have_text('2 من 6')
    expect(page.get_by_role('alert')).to_be_visible()
    page.screenshot(path=SHOTS + '/w9_name_required.png')
    page.get_by_label(re.compile('^اسم العميل')).fill('عميل المعالج')
    page.get_by_label(re.compile('^اسم العميل')).press('Enter')
    page.get_by_test_id('wizard-next').click()   # model (empty) -> problem
    page.get_by_test_id('wizard-next').click()   # problem (empty) -> deposit
    expect(counter()).to_have_text('5 من 6')
    page.get_by_role('button', name='تخطي').click()
    expect(counter()).to_have_text('6 من 6')
    page.get_by_test_id('wizard-next').click()
    expect(page.get_by_text(re.compile('تم تسجيل استلام الجهاز DV-0008'))).to_be_visible()
    d = repair(8); r = d['repair']
    assert (r['total'], r['paidTotal']) == (0, 0), r
    assert d['customer']['name'] == 'عميل المعالج' and d['customer']['phone'] == '01066667777', d['customer']
    assert not r['deviceModel'] and not r['problem'], r
    ok('empty name stays on step 2 with an error; empty fields saved as null; skip = no payment; new customer created with phone')
    page.get_by_role('button', name=re.compile('^تمام')).click(); page.wait_for_timeout(400); page.keyboard.press('Escape'); page.wait_for_timeout(400)   # closes the «تم استلام الجهاز» label dialog (existing flow)

    print('\n[F] same number again finds the customer just created; «عميل آخر؟» clears; classic form reachable')
    page.get_by_role('button', name=re.compile('عملية صيانة جديدة')).first.click()
    page.get_by_label('رقم الهاتف').fill('01066667777')
    page.get_by_label('رقم الهاتف').press('Enter')
    nm = page.get_by_label(re.compile('^اسم العميل'))
    expect(nm).to_have_value('عميل المعالج')
    page.get_by_role('button', name='عميل آخر؟').click()
    expect(counter()).to_have_text('1 من 6')
    expect(page.get_by_label('رقم الهاتف')).to_have_value('')
    page.get_by_role('button', name='النموذج القديم').click()
    expect(page.get_by_label('اسم العميل')).to_be_visible()
    expect(page.get_by_test_id('wizard-counter')).to_have_count(0)
    page.screenshot(path=SHOTS + '/w10_classic.png')
    page.get_by_role('button', name='المعالج خطوة بخطوة').click()
    expect(counter()).to_have_text('1 من 6')
    page.get_by_test_id('wizard-cancel').click()
    assert count() == n0 + 2
    ok('lookup of the new customer; «عميل آخر؟» back to step 1 with empty phone; classic form and back to wizard; Cancel saves nothing')

    print('\n[G] keyboard only: Enter = Next, Enter on the last step saves once; chips / textarea / validation keep their rules')
    n1 = count()
    page.keyboard.press('F3')
    expect(counter()).to_have_text('1 من 6')
    page.get_by_label('رقم الهاتف').fill('01088889999')
    page.get_by_label('رقم الهاتف').press('Enter')
    expect(counter()).to_have_text('2 من 6')
    nm = page.get_by_label(re.compile('^اسم العميل'))
    nm.press('Enter')                                   # empty name: Enter is blocked exactly like the button
    expect(counter()).to_have_text('2 من 6')
    expect(page.get_by_role('alert')).to_be_visible()
    nm.fill('عميل الكيبورد'); nm.press('Enter')
    expect(counter()).to_have_text('3 من 6')
    page.get_by_label('موديل الجهاز').fill('A15'); page.get_by_label('موديل الجهاز').press('Enter')
    expect(counter()).to_have_text('4 من 6')
    chip = page.get_by_role('button', name='بطارية', exact=True).first
    chip.focus(); chip.press('Space')                   # Space toggles the chip, the step does not move
    expect(counter()).to_have_text('4 من 6')
    expect(page.get_by_label('العطل')).to_have_value('بطارية')
    chip.press('Enter')                                 # Enter on a chip = Next (the chip is NOT toggled back)
    expect(counter()).to_have_text('5 من 6')
    page.get_by_test_id('wizard-back').click(); expect(counter()).to_have_text('4 من 6')
    expect(page.get_by_label('العطل')).to_have_value('بطارية')
    page.get_by_label('العطل').press('Enter')
    expect(counter()).to_have_text('5 من 6')
    page.get_by_label('مبلغ العربون (ج.م)').fill('75'); page.get_by_label('مبلغ العربون (ج.م)').press('Enter')
    expect(counter()).to_have_text('6 من 6')
    assert count() == n1
    page.get_by_role('button', name='+ إضافة ملاحظة').focus(); page.keyboard.press('Enter')   # Enter on the button opens the note box, no save
    ta = page.get_by_label('ملاحظات'); expect(ta).to_be_visible()
    ta.fill('سطر 1'); ta.press('Enter')                 # Enter in the note box is a new line, no save
    assert count() == n1 and ta.input_value() == 'سطر 1\n'
    ta.press('Shift+Tab'); 
    page.get_by_test_id('wizard-next').focus()
    page.keyboard.press('Enter'); page.keyboard.press('Enter')    # two quick Enters: ONE repair
    expect(page.get_by_text(re.compile('تم تسجيل استلام الجهاز DV-0009'))).to_be_visible()
    page.wait_for_timeout(800)
    assert count() == n1 + 1, (count(), n1)
    d = repair(9); assert d['repair']['paidTotal'] == 7500 and d['repair']['problem'] == 'بطارية' and d['repair']['notes'].strip() == 'سطر 1', d['repair']
    ok('Enter walks all 6 steps; empty name blocks Enter like the button; Space toggles a chip and Enter on it = Next; note-box/«+ note» keep their own Enter; double Enter on the last step saves exactly one repair (deposit 75)')
    page.get_by_role('button', name=re.compile('^تمام')).click(); page.wait_for_timeout(400); page.keyboard.press('Escape'); page.wait_for_timeout(400)

    print('\n[H] Esc closes the wizard (nothing saved)')
    nE = count()
    page.keyboard.press('F3')
    expect(counter()).to_have_text('1 من 6')
    page.keyboard.press('Escape')
    expect(counter()).to_have_count(0)
    assert count() == nE
    ok('Esc closes the wizard without saving')

    b.close()
    print('\nproblems:', problems or 'none')
    assert not problems, problems
print(f'\nALL PASSED ({len(passed)} groups)')
