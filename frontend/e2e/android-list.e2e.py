# Android list refresh bar, "newest" label and the restore warning, in a real browser. Drive is a scripted fake (no Google, no network).
# Run: E2E_SCRIPT=android-list.e2e.py bash frontend/e2e/run.sh
import json, os
SHOTS = os.environ.get('E2E_SHOTS', '/tmp'); os.makedirs(SHOTS, exist_ok=True)
from playwright.sync_api import sync_playwright, expect
passed = []
def ok(n): passed.append(n); print('  ✓', n)
MB = 1048576
def status(**kw):
    base = {'state': 'connected', 'busy': False, 'lastBackupAt': '2026-11-29T10:00:00.000Z', 'lastBytes': 7 * MB, 'count': 3, 'lastError': None, 'progress': None}
    base.update(kw); return base
st = {'v': status()}
rows = [
    {'id': 'a1', 'name': 'android-backup-2026-11-27T09-00-00.msbak', 'createdAt': '2026-11-27T07:00:00.000Z', 'bytes': 2 * MB, 'schemaVersion': 18, 'newest': False},
    {'id': 'a2', 'name': 'android-backup-2026-11-28T21-30-00.msbak', 'createdAt': '2026-11-28T19:30:00.000Z', 'bytes': 2 * MB, 'schemaVersion': 18, 'newest': True},
]
pending = []
def ok_json(data): return dict(status=200, content_type='application/json', body=json.dumps({'success': True, 'data': data}))
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 900}, locale='ar-EG')
    problems = []
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    page.route('**/api/settings/cloud-backup', lambda r: r.fulfill(**ok_json(st['v'])))
    page.route('**/api/settings/cloud-backup/android', lambda r: pending.append(r))
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/settings'); page.wait_for_timeout(1500)
    bar = page.get_by_test_id('android-refresh-bar')
    expect(bar).to_have_attribute('aria-valuenow', '0'); ok('first load: the refresh bar starts at a real 0%')
    assert page.evaluate("() => document.querySelector('[data-testid=android-refresh-bar] .bg-primary').style.width") == '0%'
    assert page.locator('[data-testid=android-refresh-bar] .animate-pulse').count() == 0
    page.get_by_test_id('android-refresh-bar').scroll_into_view_if_needed(); page.screenshot(path=f'{SHOTS}/refresh-1-start-0pct.png')
    seen = []
    for pct, sent in [(25, 1), (50, 2), (99, 4)]:
        st['v'] = status(progress={'phase': 'listing', 'percent': pct, 'sent': sent, 'total': 4})
        expect(bar).to_have_attribute('aria-valuenow', str(pct), timeout=6000); seen.append(pct)
        if pct == 50: page.screenshot(path=f'{SHOTS}/refresh-2-middle-50pct.png')
    st['v'] = status(progress={'phase': 'listing', 'percent': 10, 'sent': 1, 'total': 4}); page.wait_for_timeout(1500)
    assert bar.get_attribute('aria-valuenow') == '99'; ok('numbers 25 → 50 → 99 move the bar, a stale lower number never pulls it back')
    # the Drive-backup bar is not drawn for list numbers
    assert page.get_by_role('progressbar').count() == 1; ok('the Drive-backup bar is not shown for list refresh numbers')
    for r in pending: r.fulfill(**ok_json(rows))
    pending.clear(); st['v'] = status()
    expect(bar).to_have_count(0, timeout=6000); ok('list arrives: the bar disappears')
    li = page.locator('li', has_text='android-backup-2026-11-28')
    expect(li.get_by_text('الأحدث')).to_be_visible(); assert page.get_by_text('الأحدث', exact=True).count() == 1
    expect(page.locator('li', has_text='android-backup-2026-11-27').get_by_text('الأحدث')).to_have_count(0); ok('"الأحدث" only on the newest row')
    page.get_by_role('button', name='تحديث', exact=True).click(); page.wait_for_timeout(800)
    assert len(pending) == 1, len(pending)
    expect(bar).to_have_attribute('aria-valuenow', '0'); ok('refresh again: the bar starts again from 0')
    page.screenshot(path=f'{SHOTS}/refresh-3-second-refresh-0pct.png')
    for r in pending: r.fulfill(**ok_json(rows))
    pending.clear(); expect(bar).to_have_count(0, timeout=6000)
    li.get_by_role('button', name='استعادة').click()
    w = page.get_by_text('الاستعادة دي هتغيّر كل البيانات')
    expect(w).to_be_visible(); t = w.locator('xpath=..').inner_text()
    for need in ['العملاء والمخزون والموردين والصيانة والدرج وكل حاجة', 'رمز قفل البرنامج وإعدادات القفل', 'بيتدمجوا بالاسم', 'pre-restore', 'هيعيد التشغيل']:
        assert need in t, need
    page.screenshot(path=f'{SHOTS}/restore-dialog.png'); ok('restore warning: whole-data wording with the lock/technician exception, restart and pre-restore kept')
    assert not problems, problems
    b.close()
print(f'ALL PASSED ({len(passed)} groups)')
