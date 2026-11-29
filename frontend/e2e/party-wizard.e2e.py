# New customer / new supplier as 3-step wizards (real Chromium, real demo API). Run: E2E_SCRIPT=party-wizard.e2e.py bash frontend/e2e/run.sh
import json, re, urllib.error, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright, expect

API = 'http://127.0.0.1:4111/api'; TOKEN = 'dev-session-token-0123456789'
def api(path):
    req = urllib.request.Request(API + path, headers={'Authorization': 'Bearer ' + TOKEN})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
def customers(q): return api('/customers?q=' + urllib.parse.quote(q))['data']
def suppliers(): return api('/suppliers')['data']
passed = []
def ok(n): passed.append(n); print('  ✓', n)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') and 'Failed to load resource' not in m.text and 'AudioContext' not in m.text else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    dlg = page.get_by_role('dialog')
    counter = lambda: page.get_by_test_id('wizard-counter')
    page.goto('http://localhost:5173/#/customers')
    expect(page.get_by_text('أحمد علي').first).to_be_visible()

    print('\n[A] customer wizard: name -> phone -> notes; Enter = Next; Enter on notes saves, Shift+Enter is a new line')
    page.keyboard.press('F5')
    expect(counter()).to_have_text('1 من 3')
    page.get_by_label('اسم العميل').press('Enter')
    expect(dlg.get_by_text('اسم العميل مطلوب')).to_be_visible(); expect(counter()).to_have_text('1 من 3')      # empty name: blocked, with the message
    page.get_by_label('اسم العميل').fill('عميل معالج')
    page.get_by_label('اسم العميل').press('Enter'); expect(counter()).to_have_text('2 من 3')
    expect(page.get_by_label('رقم الهاتف')).to_be_focused()
    page.get_by_label('رقم الهاتف').press('Enter'); expect(counter()).to_have_text('3 من 3')                      # empty phone is fine
    expect(page.get_by_label('ملاحظات')).to_be_focused()
    page.get_by_label('ملاحظات').type('س1'); page.keyboard.press('Shift+Enter'); page.keyboard.type('س2')
    assert page.get_by_label('ملاحظات').input_value() == 'س1\nس2'; assert customers('عميل معالج') == []
    page.keyboard.press('Enter'); page.keyboard.press('Enter')                                                    # two quick Enters: ONE customer
    expect(page.get_by_text('تمت إضافة «عميل معالج»')).to_be_visible(); page.wait_for_timeout(700)
    c = customers('عميل معالج'); assert len(c) == 1 and c[0]['notes'] == 'س1\nس2' and not c[0]['phone'], c
    expect(dlg).to_have_count(0)
    ok('customer wizard: steps, empty-name block, Enter / Shift+Enter, saved once with notes')

    print('\n[B] a phone that belongs to someone else sends the owner back to the phone step')
    page.keyboard.press('F5'); page.get_by_label('اسم العميل').fill('عميل مكرر'); page.get_by_label('اسم العميل').press('Enter')
    page.get_by_label('رقم الهاتف').fill('01012345678'); page.get_by_label('رقم الهاتف').press('Enter')
    page.get_by_label('ملاحظات').press('Enter')
    expect(counter()).to_have_text('2 من 3'); expect(dlg.get_by_role('alert')).to_contain_text('مسجل'); assert customers('عميل مكرر') == []
    page.get_by_label('رقم الهاتف').fill('01199887766'); page.get_by_label('رقم الهاتف').press('Enter'); page.get_by_label('ملاحظات').press('Enter')
    expect(page.get_by_text('تمت إضافة «عميل مكرر»')).to_be_visible(); page.wait_for_timeout(600)
    c = customers('عميل مكرر'); assert len(c) == 1 and c[0]['phone'] == '01199887766', c
    ok('duplicate phone: back to step 2 with the message; fixed number saves')

    print('\n[C] focus on the page body / dialog background: Enter still = Next; Back keeps the typed values; Esc closes')
    page.keyboard.press('F5'); page.get_by_label('اسم العميل').fill('عميل فوكس')
    page.evaluate('document.activeElement.blur()'); page.keyboard.press('Enter'); expect(counter()).to_have_text('2 من 3')
    page.get_by_test_id('wizard-back').click(); expect(counter()).to_have_text('1 من 3'); expect(page.get_by_label('اسم العميل')).to_have_value('عميل فوكس')
    page.keyboard.press('Escape'); expect(dlg).to_have_count(0); assert customers('عميل فوكس') == []
    ok('body focus, Back keeps values, Esc cancels without saving')

    print('\n[D] «النموذج القديم» opens the single form (remembered); the classic form can go back; editing stays one form')
    page.keyboard.press('F5'); page.get_by_role('button', name='النموذج القديم').click()
    expect(page.locator('#cu-name')).to_be_visible()
    page.keyboard.press('Escape'); expect(dlg).to_have_count(0)
    page.keyboard.press('F5'); expect(page.locator('#cu-name')).to_be_visible()
    page.get_by_role('button', name='فتح الإضافة خطوة بخطوة').click(); expect(counter()).to_have_text('1 من 3')
    page.keyboard.press('Escape'); expect(dlg).to_have_count(0)
    page.keyboard.press('F5'); expect(counter()).to_have_text('1 من 3'); page.keyboard.press('Escape')
    page.get_by_text('أحمد علي').first.click(); page.get_by_role('button', name='تعديل البيانات').click()
    expect(page.locator('#cu-name')).to_be_visible(); assert page.get_by_test_id('wizard-counter').count() == 0
    page.keyboard.press('Escape'); expect(dlg).to_have_count(0)
    ok('classic button, back to the wizard, editing uses the single form')

    print('\n[E] supplier wizard')
    page.goto('http://localhost:5173/#/suppliers'); page.wait_for_timeout(800)
    n0 = len(suppliers())
    page.get_by_role('button', name='مورد جديد').click()
    expect(counter()).to_have_text('1 من 3')
    page.get_by_label('اسم المورد').press('Enter'); expect(dlg.get_by_text('اسم المورد مطلوب')).to_be_visible()
    page.get_by_label('اسم المورد').fill('مورد معالج'); page.get_by_label('اسم المورد').press('Enter')
    page.get_by_label('رقم الهاتف').fill('01234567890'); page.get_by_label('رقم الهاتف').press('Enter')
    page.get_by_label('ملاحظات').type('ملاحظة'); page.keyboard.press('Enter')
    expect(page.get_by_text('تمت إضافة «مورد معالج»')).to_be_visible(); page.wait_for_timeout(600)
    s = [x for x in suppliers() if x['name'] == 'مورد معالج']; assert len(suppliers()) == n0 + 1 and len(s) == 1 and s[0]['phone'] == '01234567890' and s[0]['notes'] == 'ملاحظة', s
    ok('supplier wizard saves name, phone, notes once')
    assert not problems, problems

print('\nALL', len(passed), 'GROUPS PASSED')
