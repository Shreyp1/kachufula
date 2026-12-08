// Plays whole online games against a running local server (npx wrangler dev) with bots.
// Usage: node test/live/bots.mjs [players] [games]
import { execSync } from 'node:child_process';
import { legalCards, roundCount } from '../../src/rules.js';
const BASE = 'http://127.0.0.1:8787', WS = 'ws://127.0.0.1:8787';
const N = Number(process.argv[2] || 4), GAMES = Number(process.argv[3] || 1);
const tok = u => `dev:${u}:${u}`, uid = u => 'dev-' + u;
const api = async (u, path, opts = {}) => {
  const r = await fetch(BASE + path, { ...opts, headers: { authorization: 'Bearer ' + tok(u), 'content-type': 'application/json' } });
  const b = await r.json(); if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + JSON.stringify(b)); return b;
};
const sql = q => execSync(`npx wrangler d1 execute kachufula --local --command "${q}"`, { stdio: 'pipe' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };

const run = Date.now().toString(36);
const names = Array.from({ length: N }, (_, i) => 'bot' + i + run);
for (const u of [...names, 'watch' + run, 'stranger' + run]) await api(u, '/api/data');
const pids = names.map((_, i) => 'pl' + i + run), party = 'party' + run;
for (let i = 0; i < N; i++) await api(names[0], '/api/players/' + pids[i], { method: 'PUT', body: JSON.stringify({ name: 'Bot ' + i, color: i }) });
await api(names[0], '/api/parties/' + party, { method: 'PUT', body: JSON.stringify({ name: 'Bots', memberIds: pids, createdAt: Date.now() }) });
sql(`INSERT INTO members (party_id, user_id, role, joined_at) VALUES ${[...names.slice(1), 'watch' + run].map(u => `('${party}', '${uid(u)}', 'member', 1)`).join(',')}`);
for (let i = 0; i < N; i++) {
  const p = (await api(names[i], '/api/data')).players[pids[i]];
  await api(names[i], '/api/players/' + pids[i], { method: 'PUT', body: JSON.stringify({ ...p, claimedBy: uid(names[i]) }) });
}

function connect(u, gid, onState) {
  const ws = new WebSocket(`${WS}/api/tables/${gid}/ws`);
  const c = { ws, last: null, errors: [], gone: null };
  ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'hello', token: tok(u) })));
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.type === 'state') { c.last = m; onState && onState(m, c); }
    else if (m.type === 'error') c.errors.push(m.code);
    else if (m.type === 'gone') c.gone = m.reason;
  });
  c.send = obj => ws.readyState === 1 && ws.send(JSON.stringify(obj));
  return c;
}

for (let gno = 0; gno < GAMES; gno++) {
  const gid = 'game' + gno + run;
  await api(names[0], '/api/games/' + gid, { method: 'PUT', body: JSON.stringify({ partyId: party, playerIds: pids, status: 'live', kind: 'online', reveal: 'live', trump: true, trumpOrder: ['S', 'D', 'C', 'H'], decks: 1, rounds: [], startedAt: Date.now(), online: { state: 'lobby', host: uid(names[0]) } }) });
  let moves = 0, illegalTried = 0, peeks = 0;
  const bots = [];
  const brain = i => (m, c) => {
    const s = m.state, d = s.d, me = pids[i];
    if (s.status !== 'play' || d.turn !== me || c.waiting === d.phase + d.ri + ':' + d.t + ':' + JSON.stringify(d.bids)) return;
    c.waiting = d.phase + d.ri + ':' + d.t + ':' + JSON.stringify(d.bids);
    if (d.phase === 'bid') {
      if (d.forbidden != null && illegalTried < 3) { illegalTried++; c.send({ type: 'bid', v: d.forbidden }); }
      let v = Math.floor(Math.random() * (d.m + 1)); if (v === d.forbidden) v = (v + 1) % (d.m + 1);
      c.send({ type: 'bid', v }); moves++;
    } else {
      const hand = m.you.hand, legal = legalCards(hand, d.trick), bad = hand.find(x => !legal.includes(x));
      if (bad && illegalTried < 6) { illegalTried++; c.send({ type: 'play', c: bad }); }
      c.send({ type: 'play', c: legal[Math.floor(Math.random() * legal.length)] }); moves++;
    }
  };
  for (let i = 0; i < N; i++) bots.push(connect(names[i], gid, brain(i)));
  const watcher = connect('watch' + run, gid, m => { if (m.you.hand.length) peeks++; });
  const stranger = connect('stranger' + run, gid);
  await sleep(800);
  ok(stranger.gone === 'forbidden', 'stranger refused');
  bots.forEach((b, i) => b.send({ type: 'sit', pid: pids[i] }));
  await sleep(500);
  bots[1].send({ type: 'start' }); // anyone seated may start
  // drop and rejoin one bot mid-game
  await sleep(2500);
  ok(bots[0].last.state.seats[pids[N - 1]].online === true, 'last bot shows online');
  bots[N - 1].ws.close(); await sleep(600);
  ok(bots[0].last.state.seats[pids[N - 1]].online === false, 'dropped bot shows offline');
  bots[N - 1] = connect(names[N - 1], gid, brain(N - 1));
  const t0 = Date.now();
  while (bots[0].last.state.status === 'play' && Date.now() - t0 < 240000) await sleep(300);
  await sleep(800);
  const g = (await api(names[0], '/api/data')).games[gid];
  ok(bots[0].last.state.status === 'ended', 'game ended');
  ok(g.status === 'done', 'scorebook says done');
  ok(g.rounds.length === roundCount(N, 1), `rounds ${g.rounds.length} of ${roundCount(N, 1)}`);
  ok(g.rounds.every(r => Object.values(r.won).reduce((a, b) => a + b, 0) === r.cards), 'hands add up');
  ok(peeks === 0, 'watcher never saw cards');
  const errs = bots.flatMap(b => b.errors);
  ok(errs.includes('hook') || errs.includes('must_follow'), 'illegal moves were refused: ' + [...new Set(errs)].join(','));
  ok(!errs.includes('server_error'), 'no server errors');
  console.log(`game ${gno + 1}: ${N} players, ${moves} moves, ${g.rounds.length} rounds, refused ${[...new Set(errs)].join('/')}, scores ${JSON.stringify(g.scores)}`);
  [...bots, watcher, stranger].forEach(b => { try { b.ws.close(); } catch {} });
}
console.log(fails ? fails + ' FAILURES' : 'all live checks passed');
process.exit(fails ? 1 : 0);
