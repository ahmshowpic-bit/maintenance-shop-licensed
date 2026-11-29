# Every "new" wizard opens without the old-form link, even when an old "classic" choice is saved in the browser. Run: E2E_SCRIPT=no-old-form-link.e2e.py bash frontend/e2e/run.sh
import os, re
from playwright.sync_api import sync_playwright, expect
SHOTS = os.environ.get('E2E_SHOTS', '/tmp'); os.makedirs(SHOTS, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1152, 'height': 800}, locale='ar-EG')
    page.add_init_script("try{for (const k of ['customerMode','supplierMode','itemMode','receiveMode']) localStorage.setItem('fixmanager.'+k,'classic')}catch(e){}")
    expect.set_options(timeout=8000)
    problems = []; page.on('pageerror', lambda e: problems.append(str(e)))
    page.goto('http://localhost:5173/#/inventory'); page.wait_for_timeout(1500)
    for key, total, shot in [('F4', '1 من 5', 'item'), ('F3', '1 من 6', 'receive'), ('F5', '1 من 3', 'customer')]:
        page.keyboard.press(key); expect(page.get_by_test_id('wizard-counter')).to_have_text(total)
        expect(page.get_by_role('button', name='النموذج القديم')).to_have_count(0)
        expect(page.get_by_text('النموذج القديم')).to_have_count(0)
        page.screenshot(path=f'{SHOTS}/nolink-{shot}.png'); print('  ✓', key, shot, 'wizard without the old-form link (old saved choice ignored)')
        page.get_by_test_id('wizard-cancel').click(); page.wait_for_timeout(300)
    page.goto('http://localhost:5173/#/suppliers'); page.wait_for_timeout(800)
    page.get_by_role('button', name='مورد جديد').click(); expect(page.get_by_test_id('wizard-counter')).to_have_text('1 من 3')
    expect(page.get_by_text('النموذج القديم')).to_have_count(0); print('  ✓ supplier wizard without the link')
    assert not problems, problems
    b.close()
print('ALL PASSED')
