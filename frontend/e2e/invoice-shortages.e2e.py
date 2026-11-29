# Supplier invoice: the shortages filter lives inside the item search. Run: E2E_SCRIPT=invoice-shortages.e2e.py bash frontend/e2e/run.sh
import json, urllib.request
from playwright.sync_api import sync_playwright, expect
API = 'http://127.0.0.1:4111/api'; TOKEN = 'dev-session-token-0123456789'
def call(path, body=None):
    r = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None, headers={'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json'}, method='POST' if body is not None else 'GET')
    return json.load(urllib.request.urlopen(r))['data']
alerts = call('/inventory/alerts')
assert len(alerts) >= 3, alerts
sup = call('/suppliers', {'name': 'مورد النواقص', 'phone': None, 'notes': None})
passed = []
def ok(n): passed.append(n); print('  ✓', n)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []
    page.on('console', lambda m: problems.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') and 'Failed to load resource' not in m.text and 'AudioContext' not in m.text else None)
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/suppliers'); page.wait_for_timeout(1000)
    page.locator('button[aria-label^="تسجيل فاتورة شراء"]').first.click()
    dlg = page.get_by_role('dialog')
    expect(dlg.get_by_text('نواقص المخزون (اضغط للإضافة)')).to_have_count(0)            # the blue chips on top are gone
    box = page.locator('[data-field="item"]').first
    box.click()
    lb = page.get_by_role('listbox', name='أصناف المخزون')
    expect(lb.get_by_role('button', name=f'نواقص ({len(alerts)})')).to_be_visible()
    expect(lb.get_by_role('button', name='الكل')).to_have_attribute('aria-pressed', 'true')
    ok('no blue chips on top; «الكل | نواقص (N)» under the search box')

    lb.get_by_role('button', name=f'نواقص ({len(alerts)})').click()
    expect(box).to_be_focused()                                                         # clicking the chip does not take the focus away
    expect(lb.get_by_role('option')).to_have_count(len(alerts))
    expect(lb.get_by_role('option').first).to_contain_text('نافد')
    first = alerts[0]['name']
    box.fill(first.split()[0]); page.wait_for_timeout(400)
    n = lb.get_by_role('option').count(); assert 1 <= n <= len(alerts)
    for i in range(n): assert first.split()[0].lower() in lb.get_by_role('option').nth(i).inner_text().lower()
    ok('the shortages list shows only low / out items, filtered by what is typed, focus stays in the box')

    box.fill(''); expect(lb.get_by_role('option')).to_have_count(len(alerts))
    page.keyboard.press('ArrowDown'); page.keyboard.press('Enter')                       # pick the 2nd one with the keyboard
    page.wait_for_timeout(700)
    qty = page.locator('[data-field="qty"]').first
    expect(qty).to_be_focused()
    assert int(qty.input_value()) >= 1
    expect(dlg).to_contain_text(alerts[1]['name'].split()[0])
    ok('picking a shortage adds the line with the restock quantity and jumps to the quantity')

    page.get_by_role('button', name='إضافة صنف').click(); page.wait_for_timeout(400)
    boxes = page.locator('[data-field="item"]')
    boxes.last.click(); page.wait_for_timeout(500)
    page.keyboard.press('ArrowLeft'); page.wait_for_timeout(200)
    expect(page.get_by_role('listbox', name='أصناف المخزون').get_by_role('button', name=f'نواقص ({len(alerts)})')).to_have_attribute('aria-pressed', 'true')
    page.keyboard.press('ArrowRight'); expect(page.get_by_role('listbox', name='أصناف المخزون').get_by_role('button', name='الكل')).to_have_attribute('aria-pressed', 'true')
    ok('keyboard: ← → on an empty box switch the filter; the normal search still works')
    page.keyboard.press('Escape')
    assert not problems, problems
print('\nALL', len(passed), 'GROUPS PASSED')
