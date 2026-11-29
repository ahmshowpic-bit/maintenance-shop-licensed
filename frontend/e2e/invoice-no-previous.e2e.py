# The supplier invoice must NOT show «اشتريتها من هذا المورد من قبل», even when the supplier has REAL previous purchases.
# Run: E2E_SCRIPT=invoice-no-previous.e2e.py bash frontend/e2e/run.sh
import json, os, urllib.request
SHOTS = os.environ.get('E2E_SHOTS', '/tmp'); os.makedirs(SHOTS, exist_ok=True)
from playwright.sync_api import sync_playwright, expect
API = 'http://127.0.0.1:4111/api'; TOKEN = 'dev-session-token-0123456789'
def call(path, body=None, method=None):
    r = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, headers={'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json'}, method=method or ('POST' if body is not None else 'GET'))
    try: return json.load(urllib.request.urlopen(r))['data']
    except urllib.error.HTTPError as e: raise SystemExit(f'{path}: {e.code} {e.read().decode()[:300]}')
items = call('/inventory/items?pageSize=5'); items = items['items'] if isinstance(items, dict) and 'items' in items else items
assert len(items) >= 2, items
sup = call('/suppliers', {'name': 'Mostafa Blue', 'phone': None, 'notes': None})
res = call(f"/suppliers/{sup['id']}/invoices", {'lines': [{'itemId': items[0]['id'], 'quantity': 3, 'unitCost': 5000}, {'itemId': items[1]['id'], 'quantity': 2, 'unitCost': 7000}], 'paidNow': 0, 'fundFrom': 'external'})
assert len(res['purchases']) == 2, res
st = call(f"/suppliers/{sup['id']}/statement")
assert len(st['purchases']) >= 2, 'the supplier must really have previous purchases'
passed = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []; page.on('pageerror', lambda e: problems.append(str(e)))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/suppliers'); page.wait_for_timeout(1500)
    row = page.locator('tr, li, div', has_text='Mostafa Blue').last
    btn = page.locator('button[aria-label*="Mostafa Blue"][aria-label^="تسجيل فاتورة شراء"]')
    (btn if btn.count() else page.locator('button[aria-label^="تسجيل فاتورة شراء"]').last).first.click()
    dlg = page.get_by_role('dialog'); expect(dlg).to_be_visible(); page.wait_for_timeout(1500)   # statement/previous data would have loaded by now
    assert 'Mostafa Blue' in dlg.inner_text(), dlg.inner_text()[:200]
    expect(dlg.get_by_text('اشتريتها من هذا المورد')).to_have_count(0)
    expect(dlg.get_by_text('أصناف سابقة')).to_have_count(0)
    assert page.locator('body').inner_text().count('اشتريتها') == 0
    page.screenshot(path=f'{SHOTS}/invoice-real-purchases-no-previous.png')
    print('  ✓ supplier with 2 real previous purchases: no "bought before" section'); passed.append(1)
    add = dlg.get_by_role('button', name='إضافة صنف'); assert 'bg-primary' in add.get_attribute('class') and 'text-white' in add.get_attribute('class'), add.get_attribute('class')
    dlg.get_by_text('فاتورة شراء من').first.click(); page.wait_for_timeout(300)
    page.screenshot(path=f'{SHOTS}/invoice-add-item-primary.png'); print('  ✓ "إضافة صنف" is the primary (blue) button'); passed.append(3)
    n0 = page.locator('[data-field="item"]').count(); add.focus(); page.keyboard.press('Enter'); page.wait_for_timeout(400)
    assert page.locator('[data-field="item"]').count() == n0 + 1; print('  ✓ it still adds a row from the keyboard'); passed.append(4)
    page.locator('[data-field="item"]').first.click(); page.keyboard.press('ArrowDown'); page.keyboard.press('Enter'); page.wait_for_timeout(500)
    expect(page.locator('[data-field="qty"]').first).to_have_value('1'); print('  ✓ quantity 1'); passed.append(2)
    expect(dlg.get_by_text('اشتريتها من هذا المورد')).to_have_count(0)
    assert not problems, problems
    b.close()
print('ALL', len(passed), 'PASSED')
