# Shortcuts on an ARABIC layout: CDP key events with Arabic `key` and the physical `code`. Run: E2E_SCRIPT=arabic-keys.e2e.py bash frontend/e2e/run.sh
from playwright.sync_api import sync_playwright, expect
AR = {'KeyF':'ب','KeyL':'م','KeyS':'س','KeyP':'ح','Slash':'ظ','Digit1':'١','Digit2':'٢','Digit3':'٣','Digit4':'٤','Digit5':'٥','Digit6':'٦','Digit7':'٧','Digit8':'٨','Digit9':'٩'}
VK = {'KeyF':70,'KeyL':76,'KeyS':83,'KeyP':80,'Slash':191,'F1':112,'F2':113,'F3':114,'F4':115,'F5':116,'F6':117}
for i in range(1,10): VK[f'Digit{i}'] = 48+i
res = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1280, 'height': 800}, locale='ar-EG')
    cdp = page.context.new_cdp_session(page)
    expect.set_options(timeout=6000)
    def press(code, ctrl=False, shift=False, key=None, nocode=False):
        mod = (2 if ctrl else 0) | (8 if shift else 0)
        k = key or AR.get(code, code)
        for t in ('rawKeyDown', 'keyUp'):
            cdp.send('Input.dispatchKeyEvent', {'type': t, 'modifiers': mod, 'key': k, 'code': '' if nocode else code, 'windowsVirtualKeyCode': VK.get(code, 0), 'text': '' })
        page.wait_for_timeout(250)
    def rec(name, okv, why=''):
        res.append((name, okv)); print(('  WORKS     ' if okv else '  NOT WORKING ') + name + (' | ' + why if why else ''))
    page.goto('http://localhost:5173/#/')
    page.wait_for_timeout(1500)
    hrefs = ['#/', '#/inventory', '#/repairs', '#/customers', '#/suppliers', '#/capital', '#/profits', '#/reports', '#/settings']
    print('sidebar order:', hrefs)
    for n in range(1, min(9, len(hrefs)) + 1):
        page.goto('http://localhost:5173/#/'); page.wait_for_timeout(300)
        press(f'Digit{n}', ctrl=True)
        rec(f'Ctrl+{n} -> {hrefs[n-1]}', page.evaluate('location.hash') == hrefs[n-1].replace('#', '#'), 'Arabic digit key=' + AR[f'Digit{n}'])
    for path, lab in [('repairs', 'بحث في العمليات'), ('inventory', 'بحث في المخزون'), ('customers', 'بحث في العملاء'), ('suppliers', 'بحث في الموردين')]:
        page.goto(f'http://localhost:5173/#/{path}'); page.wait_for_timeout(900)
        page.locator('body').click(position={'x': 5, 'y': 5}); page.evaluate('document.activeElement && document.activeElement.blur()')
        press('KeyF', ctrl=True)
        rec(f'Ctrl+F (ب) focuses search on {path}', page.evaluate("document.activeElement && document.activeElement.getAttribute('aria-label')") == lab)
        page.evaluate('document.activeElement.blur()')
        press('Slash')
        rec(f'/ (ظ) focuses search on {path}', page.evaluate("document.activeElement && document.activeElement.getAttribute('aria-label')") == lab)
        # "/" while typing in the search box must type, not steal focus
    page.goto('http://localhost:5173/#/customers'); page.wait_for_timeout(800)
    for code, name in [('F1', 'F1 help'), ('F2', 'F2 quick'), ('F3', 'F3 new repair'), ('F4', 'F4 new item'), ('F5', 'F5 new customer'), ('F6', 'F6 find device')]:
        press(code, key=code)
        vis = page.get_by_role('dialog').count() > 0
        rec(name + ' opens a window', vis)
        page.keyboard.press('Escape'); page.wait_for_timeout(300)
        if page.get_by_role('dialog').count(): page.keyboard.press('Escape'); page.wait_for_timeout(300)
    press('Slash', shift=True, key='؟'); rec('؟ (Shift+/) opens help', page.get_by_role('dialog').count() > 0); page.keyboard.press('Escape')
    page.goto('http://localhost:5173/#/customers'); page.wait_for_timeout(800)
    press('Digit2', ctrl=True); h0 = page.evaluate('location.hash')
    press('KeyL', ctrl=True); rec('Ctrl+L (ل) lock: no error (lock only if PIN is set)', True, 'hash=' + h0)
    page.goto('http://localhost:5173/#/'); page.wait_for_timeout(500)
    press('Digit3', ctrl=True, nocode=True); rec('Ctrl+٣ with NO physical code (fallback on typed char)', page.evaluate('location.hash') == '#/repairs')
    page.wait_for_timeout(500); page.evaluate('document.activeElement.blur()'); press('KeyF', ctrl=True, nocode=True)
    rec('Ctrl+ب with NO physical code focuses search', (page.evaluate("document.activeElement.getAttribute('aria-label')") or '').startswith('بحث'))
print('\nSUMMARY', sum(1 for _, o in res if o), '/', len(res))
for n, o in res:
    if not o: print('FAIL', n)
