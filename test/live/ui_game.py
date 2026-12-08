# Four browser windows play an online game through the app's own screens.
from playwright.sync_api import sync_playwright
import json, subprocess, random, sys, time
N = int(sys.argv[1]) if len(sys.argv) > 1 else 4
cfg = json.loads(subprocess.check_output(['node', 'test/live/setup.mjs', str(N)], cwd='/home/claude/kachufula'))
party, pids, users = cfg['party'], cfg['pids'], cfg['users']
errs = []; shots = set()
def shot(pg, name):
    if name not in shots: shots.add(name); pg.screenshot(path=f'/tmp/ui_{name}.png')
with sync_playwright() as p:
    b = p.chromium.launch()
    pages = []
    for u in users:
        pg = b.new_page(viewport={'width': 390, 'height': 844})
        pg.on('pageerror', lambda e, u=u: errs.append(u + ': ' + str(e)))
        pg.goto(f'http://127.0.0.1:8787/?dev={u}'); pages.append(pg)
    time.sleep(2)
    host = pages[0]
    host.click(f'[data-act="openParty"][data-id="{party}"]'); time.sleep(0.3)
    host.click('[data-act="newGame"]'); time.sleep(0.3)
    host.click('[data-act="setPlayMode"][data-v="app"]')
    while host.query_selector('[data-act="seatRemove"]'): host.click('[data-act="seatRemove"]')
    for pid in pids: host.click(f'[data-act="seatAdd"][data-id="{pid}"]')
    host.click('#sheet-primary'); time.sleep(2.5)
    shot(host, 'lobby_host')
    for pg in pages[1:]:
        pg.reload(); time.sleep(1.5)
        pg.click(f'[data-act="openParty"][data-id="{party}"]'); time.sleep(0.4)
        pg.click('[data-act="openLive"]'); time.sleep(1.5)
    for pg in pages:
        el = pg.query_selector('[data-act="onSit"]')
        if el: el.click(); time.sleep(0.5)
    time.sleep(1); shot(host, 'lobby_full')
    host.click('[data-act="onStart"]'); time.sleep(2)
    rounds_target = 3; reloaded = False; t0 = time.time()
    while time.time() - t0 < 240:
        progressed = False
        for i, pg in enumerate(pages):
            try:
                if pg.query_selector('[data-act="onBidPick"]'):
                    vals = pg.eval_on_selector_all('[data-act="onBidPick"]:not([disabled])', 'e => e.map(x => x.dataset.v)')
                    if vals:
                        pg.click(f'[data-act="onBidPick"][data-v="{random.choice(vals)}"]', timeout=1500); shot(pg, 'bid')
                        pg.click('[data-act="onBid"]', timeout=1500); progressed = True
                elif pg.query_selector('[data-act="onPlay"]'):
                    vals = pg.eval_on_selector_all('[data-act="onPick"]:not([disabled])', 'e => e.map(x => x.dataset.v)')
                    if vals:
                        c = random.choice(vals); pg.click(f'[data-act="onPick"][data-v="{c}"]', timeout=1500); shot(pg, 'pick')
                        pg.click('[data-act="onPlay"]', timeout=1500); progressed = True
            except Exception as e: pass
            if pg.query_selector('.trick.fresh'): shot(pg, 'trick_won')
            if pg.query_selector('.opts'): shot(pg, 'round_points')
        done = host.evaluate('KACHU.debug().rounds')
        if done >= 2 and not reloaded:
            reloaded = True; pages[2].reload(); time.sleep(2.5)  # a player drops and comes back
            pages[2].click(f'[data-act="openParty"][data-id="{party}"]'); time.sleep(0.4); pages[2].click('[data-act="openLive"]'); time.sleep(2)
            shot(pages[2], 'after_rejoin')
        if done >= rounds_target: break
        time.sleep(0.15 if progressed else 0.4)
    shot(host, 'midgame')
    # host ends the game early and everyone gets results
    host.click('[data-act="onMenu"]'); time.sleep(0.3)
    host.click('.asheet button:has-text("End Now and Save")'); time.sleep(0.3)
    host.click('.asheet button:has-text("End and Save")'); time.sleep(3)
    shot(pages[1], 'results_other')
    rec = host.evaluate("fetch('/api/data',{headers:{authorization:'Bearer dev:%s:%s'}}).then(r=>r.json())" % (users[0], users[0]))
    g = [x for x in rec['games'].values() if x.get('kind') == 'online'][0]
    print('game status', g['status'], 'rounds', len(g['rounds']), 'scores', g.get('scores'))
    b.close()
print('shots', sorted(shots)); print('errors:', errs[:5] or 'none')
