# Leader invites a friend by link; the friend joins, links their player, and they play an online game.
from playwright.sync_api import sync_playwright
import time, random, re, json, urllib.request
tag = hex(int(time.time()))[2:]
A, B, C = 'asha' + tag, 'bhavya' + tag, 'chirag' + tag
def api(u, path, data=None, method=None):
    req = urllib.request.Request('http://127.0.0.1:8787' + path, data=json.dumps(data).encode() if data is not None else None,
        method=method or ('PUT' if data is not None else 'GET'), headers={'authorization': f'Bearer dev:{u}:{u}', 'content-type': 'application/json'})
    return json.loads(urllib.request.urlopen(req).read())
api(A, '/api/data')
for pid, name in [('pa' + tag, 'Asha'), ('pb' + tag, 'Bhavya'), ('pc' + tag, 'Chirag')]: api(A, '/api/players/' + pid, {'name': name, 'color': 1})
api(A, '/api/parties/party' + tag, {'name': 'Hostel Fridays', 'memberIds': ['pa' + tag, 'pb' + tag, 'pc' + tag], 'createdAt': 1})
errs = []
txt = pg = None
with sync_playwright() as p:
    b = p.chromium.launch()
    def page(u, path='/'):
        pg = b.new_page(viewport={'width': 390, 'height': 844}); pg.on('pageerror', lambda e: errs.append(u + ': ' + str(e)))
        pg.goto(f'http://127.0.0.1:8787{path}?dev={u}'); time.sleep(1.6); return pg
    a = page(A)
    a.click(f'[data-act="openParty"][data-id="party{tag}"]'); time.sleep(0.3)
    a.click('[data-act="partySeg"][data-v="members"]'); time.sleep(0.3)
    a.click('[data-act="inviteOpen"]'); time.sleep(1.2)
    a.screenshot(path='/tmp/inv_sheet.png')
    link = a.inner_text('.sheet-body .row-title')
    code = link.rsplit('/', 1)[-1]
    print('link', link)
    # a stranger without the link sees nothing
    c = page(C); print('chirag sees party before joining?', 'Hostel Fridays' in c.inner_text('#screen'))
    bb = page(B, '/join/' + code)
    bb.screenshot(path='/tmp/inv_join.png')
    bb.click('#sheet-primary'); time.sleep(2)
    print('bhavya in party page?', 'Hostel Fridays' in bb.inner_text('#screen'))
    bb.click('[data-act="tab"][data-v="me"]'); time.sleep(0.3)
    bb.click(f'[data-act="linkMe"][data-id="pb{tag}"]'); time.sleep(1.2)
    # asha sees bhavya in People after a sync
    a.click('#sheet-primary'); time.sleep(0.2); a.reload(); time.sleep(1.8)
    a.click(f'[data-act="openParty"][data-id="party{tag}"]'); time.sleep(0.3); a.click('[data-act="partySeg"][data-v="members"]'); time.sleep(0.3)
    a.screenshot(path='/tmp/inv_people.png', full_page=True)
    people = re.sub(r'\s+', ' ', a.inner_text('#screen'))
    print('people:', people[people.find('PEOPLE'):][:160])
    # they play: asha links herself, starts a 2-player online table
    a.click('[data-act="tab"][data-v="me"]'); time.sleep(0.3); a.click(f'[data-act="linkMe"][data-id="pa{tag}"]'); time.sleep(1.2)
    a.click('[data-act="tab"][data-v="parties"]'); time.sleep(0.3)
    a.click('[data-act="newGame"]'); time.sleep(0.3); a.click('[data-act="setPlayMode"][data-v="app"]')
    while a.query_selector('[data-act="seatRemove"]'): a.click('[data-act="seatRemove"]')
    a.click(f'[data-act="seatAdd"][data-id="pa{tag}"]'); a.click(f'[data-act="seatAdd"][data-id="pb{tag}"]')
    a.click('#sheet-primary'); time.sleep(2.5); a.click('[data-act="onSit"]'); time.sleep(0.5)
    bb.click('[data-act="tab"][data-v="parties"]'); bb.reload(); time.sleep(1.8)
    bb.click(f'[data-act="openParty"][data-id="party{tag}"]'); time.sleep(0.3); bb.click('[data-act="openLive"]'); time.sleep(1.5)
    bb.click('[data-act="onSit"]'); time.sleep(0.6); a.click('[data-act="onStart"]'); time.sleep(1.5)
    t0 = time.time()
    while time.time() - t0 < 90 and a.evaluate('KACHU.debug().rounds') < 2:
        for pg in (a, bb):
            try:
                if pg.query_selector('[data-act="onBidPick"]'):
                    v = pg.eval_on_selector_all('[data-act="onBidPick"]:not([disabled])', 'e=>e.map(x=>x.dataset.v)')
                    if v: pg.click(f'[data-act="onBidPick"][data-v="{random.choice(v)}"]', timeout=1500); pg.click('[data-act="onBid"]', timeout=1500)
                elif pg.query_selector('[data-act="onPlay"]'):
                    v = pg.eval_on_selector_all('[data-act="onPick"]:not([disabled])', 'e=>e.map(x=>x.dataset.v)')
                    if v: pg.click(f'[data-act="onPick"][data-v="{random.choice(v)}"]', timeout=1500); pg.click('[data-act="onPlay"]', timeout=1500)
            except Exception: pass
        time.sleep(0.3)
    print('rounds played together:', a.evaluate('KACHU.debug().rounds'))
    # asha removes bhavya; bhavya loses access
    a.click('[data-act="onMenu"]'); time.sleep(0.3); a.click('.asheet button:has-text("End Now and Save")'); time.sleep(0.3); a.click('.asheet button:has-text("End and Save")'); time.sleep(2.5)
    a.click('[data-act="closeLive"]') if a.query_selector('[data-act="closeLive"]') else None; time.sleep(0.5)
    a.reload(); time.sleep(1.8); a.click(f'[data-act="openParty"][data-id="party{tag}"]'); time.sleep(0.3); a.click('[data-act="partySeg"][data-v="members"]'); time.sleep(0.3)
    a.click(f'[data-act="personMenu"][data-id="dev-{B}"]'); time.sleep(0.3); a.click('.asheet button:has-text("Remove")'); time.sleep(1.5)
    bb.reload(); time.sleep(1.8)
    print('bhavya still sees party after removal?', 'Hostel Fridays' in bb.inner_text('#screen'))
    b.close()
print('errors:', errs or 'none')
