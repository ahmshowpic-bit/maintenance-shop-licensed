# Drive card progress in a real browser. The "Drive" is a scripted fake: the status endpoint is answered by this script (no Google, no network).
# Run: E2E_SCRIPT=cloud-progress.e2e.py bash frontend/e2e/run.sh
import json
from playwright.sync_api import sync_playwright, expect
passed = []
def ok(n): passed.append(n); print('  ✓', n)
MB = 1048576
state = {'v': None}
def status(**kw):
    base = {'state': 'connected', 'busy': False, 'lastBackupAt': '2026-11-29T10:00:00.000Z', 'lastBytes': 7 * MB, 'count': 3, 'lastError': None, 'progress': None}
    base.update(kw); return base
state['v'] = status(busy=True, progress={'phase': 'packing', 'percent': 0, 'sent': 0, 'total': 0})
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    problems = []
    page.on('pageerror', lambda e: problems.append(f'PAGEERROR: {e}'))
    page.route('**/api/settings/cloud-backup', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'success': True, 'data': state['v']})) if r.request.method == 'GET' else r.continue_())
    expect.set_options(timeout=8000)
    page.goto('http://localhost:5173/#/settings'); page.wait_for_timeout(1500)
    bar = page.get_by_role('progressbar').first
    expect(bar).to_have_attribute('aria-valuenow', '0'); expect(bar).to_contain_text('تجهيز'); ok('packing: bar at 0 with its label')
    seen = []
    for pct, sent in [(10, 1 * MB), (45, 3.2 * MB), (99, 7 * MB)]:
        state['v'] = status(busy=True, progress={'phase': 'uploading', 'percent': pct, 'sent': int(sent), 'total': 7 * MB})
        expect(bar).to_have_attribute('aria-valuenow', str(pct), timeout=6000)
        txt = bar.inner_text(); assert '%' in txt and 'م.ب' in txt, txt; seen.append(int(bar.get_attribute('aria-valuenow')))
        w = page.evaluate("() => document.querySelector('[role=progressbar] .bg-primary').style.width"); assert w == f'{pct}%', w
    assert seen == sorted(seen) and max(seen) <= 100; ok('upload: 10% → 45% → 99% with sizes in the label, bar width follows, never backwards or above 100')
    state['v'] = status(busy=True, progress={'phase': 'downloading', 'percent': 30, 'sent': 2 * MB, 'total': 7 * MB})
    expect(bar).to_have_attribute('aria-valuenow', '30', timeout=6000); expect(bar).to_contain_text('تنزيل'); ok('download/restore step shows its own label and percent')
    state['v'] = status(busy=True, progress={'phase': 'verifying', 'percent': 100, 'sent': 7 * MB, 'total': 7 * MB})
    expect(bar).to_contain_text('فحص', timeout=6000); ok('verifying step')
    state['v'] = status(busy=False, progress=None, lastError={'code': 'network', 'message': 'تعذّر الاتصال بـ Google'})
    expect(page.get_by_role('progressbar')).to_have_count(0, timeout=6000)
    expect(page.get_by_text('تعذّر الاتصال بـ Google').first).to_be_visible(); ok('after a failure the bar is gone (reset) and the error is shown')
    assert not problems, problems
    b.close()
print(f'ALL PASSED ({len(passed)} groups)')
