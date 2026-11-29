# Enter / Esc in ordinary dialogs (real Chromium, real demo API). Run: E2E_SCRIPT=dialog-keys.e2e.py bash frontend/e2e/run.sh
import json, os, re, urllib.error, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright, expect

API = 'http://127.0.0.1:4111/api'
TOKEN = 'dev-session-token-0123456789'
def api(path):
    req = urllib.request.Request(API + path, headers={'Authorization': 'Bearer ' + TOKEN})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
def customers(q): return api('/customers?q=' + urllib.parse.quote(q))['data']
def items(q): return api('/inventory/items/search?q=' + urllib.parse.quote(q) + '&limit=50')['data']
passed = []
def ok(n): passed.append(n); print('  ✓', n)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    # the old saved "classic form" choice from earlier versions must be ignored: the wizard is the only way to create
    page.add_init_script("try{localStorage.setItem('fixmanager.customerMode','classic');localStorage.setItem('fixmanager.supplierMode','classic');localStorage.setItem('fixmanager.itemMode','classic');localStorage.setItem('fixmanager.receiveMode','classic')}catch(e){}")
    problems = []
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') and 'Failed to load resource' not in m.text and 'AudioContext' not in m.text else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/customers')
    expect(page.get_by_text('أحمد علي').first).to_be_visible()
    dlg = page.get_by_role('dialog')

    def open_edit():
        page.get_by_text('أحمد علي').first.click(); page.get_by_role('button', name='تعديل البيانات').click(); expect(dlg).to_be_visible()
    print('\n[A] customer EDIT dialog (the single form): Enter in the name saves once, Enter in the note box does not, Esc closes')
    page.keyboard.press('F5'); expect(page.get_by_test_id('wizard-counter')).to_have_text('1 من 3'); page.keyboard.press('Escape'); expect(dlg).to_have_count(0)   # F5 = wizard, even with the old saved choice
    open_edit()
    page.locator('#cu-name').fill('')
    page.locator('#cu-name').press('Enter')
    expect(dlg.get_by_text('اسم العميل مطلوب')).to_be_visible()            # validation still blocks Enter exactly like the button
    page.locator('#cu-name').fill('أحمد علي انتر')
    page.locator('#cu-notes').fill('س1'); page.locator('#cu-notes').press('Enter')
    assert customers('أحمد علي انتر') == []                                # Enter in the textarea: new line, no save
    page.wait_for_timeout(400)
    page.locator('#cu-name').press('Enter'); page.locator('#cu-name').press('Enter')
    expect(page.get_by_text('تم تعديل «أحمد علي انتر»')).to_be_visible()
    page.wait_for_timeout(700)
    assert len(customers('أحمد علي انتر')) == 1, customers('أحمد علي انتر')
    page.keyboard.press('Escape')
    ok('validation blocks Enter; textarea Enter = new line; Enter saves once even when pressed twice; F5 opens the wizard despite the old saved choice')

    print('\n[B] item EDIT form (the single form): Enter in the models box adds a model (no save); Enter in the name saves')
    page.goto('http://localhost:5173/#/inventory')
    expect(page.get_by_text('Samsung A12 بطارية').first).to_be_visible()
    page.keyboard.press('F4'); expect(page.get_by_test_id('wizard-counter')).to_have_text('1 من 5'); page.keyboard.press('Escape'); expect(dlg).to_have_count(0)
    page.get_by_role('button', name=re.compile('^المزيد لـ')).first.click(); page.get_by_role('menuitem', name='تعديل').click()
    expect(dlg.get_by_role('heading', name=re.compile('^تعديل'))).to_be_visible()
    dlg.get_by_label('اسم الصنف').fill('صنف انتر')
    m = dlg.get_by_label('الموديلات المتوافقة')
    if not m.is_visible(): dlg.get_by_role('button', name=re.compile('^تفاصيل إضافية')).click()      # an existing item may already show its details
    m.fill('Z9'); m.press('Enter')
    expect(dlg.get_by_text('Z9', exact=True)).to_have_count(1)
    assert items('صنف انتر') == []
    dlg.get_by_label('اسم الصنف').press('Enter')
    expect(page.get_by_text('تم تعديل «صنف انتر»')).to_be_visible()
    page.wait_for_timeout(500)
    assert len([i for i in items('صنف انتر') if i['name'] == 'صنف انتر']) == 1
    ok('models-box Enter keeps its own job; Enter in the name saves one edited item')

    print('\n[C] destructive dialogs are NOT wired for Enter (source check, not a browser check)')
    import pathlib, re
    src = pathlib.Path(__file__).resolve().parent.parent / 'src'
    for f in ['DeleteCustomerDialog','DeleteRepairDialog','DeleteItemDialog','DeleteSupplierDialog','FailedRepairDialog','BackupActionDialog','ShiftSummaryDialog']:
        hits = list(src.rglob(f + '.tsx'))
        assert hits, f
        assert 'enterSubmits' not in hits[0].read_text(encoding='utf-8'), f
    ok('no delete/fail/restore/lock dialog opts in to enterSubmits')

    print('\n[D] Ctrl+S saves once from a note box; first field is focused on open; Ctrl+P prints on Reports only')
    page.goto('http://localhost:5173/#/customers'); expect(page.get_by_text('أحمد علي').first).to_be_visible()
    open_edit()
    assert page.evaluate("document.activeElement && document.activeElement.id") == 'cu-name'
    page.locator('#cu-name').fill('عميل سيف'); page.locator('#cu-notes').click()
    page.keyboard.press('Control+s'); page.keyboard.press('Control+s')
    expect(page.get_by_text('تم تعديل «عميل سيف»')).to_be_visible(); page.wait_for_timeout(700)
    assert len(customers('عميل سيف')) == 1
    page.goto('http://localhost:5173/#/suppliers'); page.wait_for_timeout(800)
    page.get_by_role('button', name=re.compile('مورد جديد')).first.click(); expect(dlg).to_be_visible()
    assert page.evaluate("(() => { const a = document.activeElement; return !!a && a.closest('[role=dialog]') && ['INPUT','TEXTAREA'].includes(a.tagName) })()")
    page.keyboard.press('Escape'); expect(dlg).to_have_count(0)
    page.evaluate("window.__prints = 0; window.print = () => { window.__prints++ }")
    page.goto('http://localhost:5173/#/reports'); page.wait_for_timeout(1200)
    page.evaluate("window.print = () => { window.__prints = (window.__prints || 0) + 1 }")
    page.evaluate('window.__prints = 0'); page.keyboard.press('Control+p'); page.wait_for_timeout(300); assert page.evaluate('window.__prints') == 1, page.evaluate('window.__prints')
    page.keyboard.press('F5'); expect(dlg).to_be_visible()
    page.keyboard.press('Control+p'); assert page.evaluate('window.__prints') == 1      # a window is open: no print
    page.keyboard.press('Escape')
    page.goto('http://localhost:5173/#/customers'); page.wait_for_timeout(600)
    page.keyboard.press('Control+p'); assert page.evaluate('window.__prints || 0') in (0, 1)
    ok('Ctrl+S saves one edited customer even twice; first field focused on open (customer + supplier dialogs); Ctrl+P prints once on Reports, not with a window open')

    b.close()
    print('\nproblems:', problems or 'none')
    assert not problems, problems
print(f'\nALL PASSED ({len(passed)} groups)')
