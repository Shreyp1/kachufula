import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTable, act, dealNext, derive, publicState, privateState, gameRecordPatch, seatOf } from '../src/table.js';
import { legalCards, roundCount } from '../src/rules.js';

let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const ctxFor = (st, pid) => ({ claimedBy: 'u-' + pid });
const refused = (fn, code) => assert.throws(fn, e => e.code === code, 'expected ' + code);

function seatedTable(n, decks = 1) {
  const ids = Array.from({ length: n }, (_, i) => 'p' + i);
  const st = newTable('g1', 'party', { playerIds: ids, decks, trump: true, online: { host: 'u-p0' } });
  ids.forEach(p => act(st, 'u-' + p, { type: 'sit', pid: p }, ctxFor(st, p)));
  return st;
}

/** Plays a whole game with bots making random legal moves, also trying illegal ones on the way. */
function playOut(st) {
  act(st, 'u-p0', { type: 'start' });
  let steps = 0, checksOfSecrecy = 0;
  while (st.status === 'play') {
    if (++steps > 50000) throw new Error('stuck');
    const d = derive(st);
    if (d.phase === 'deal') { assert.equal(dealNext(st), true); continue; }
    const uid = 'u-' + d.turn, other = st.playerIds.find(p => p !== d.turn);
    if (d.phase === 'bid') {
      refused(() => act(st, 'u-' + other, { type: 'bid', v: 0 }), seatOf(st, 'u-' + other) && derive(st).turn !== other ? 'not_your_turn' : 'x');
      if (d.forbidden != null) refused(() => act(st, uid, { type: 'bid', v: d.forbidden }), 'hook');
      refused(() => act(st, uid, { type: 'bid', v: d.m + 1 }), 'bad_bid');
      let v = Math.floor(rnd() * (d.m + 1)); if (v === d.forbidden) v = (v + 1) % (d.m + 1);
      act(st, uid, { type: 'bid', v });
    } else {
      const hand = privateState(st, uid).hand;
      assert.equal(hand.length, d.m - d.t);
      // secrecy: nothing another player is holding appears in what everyone receives
      // (each round is a fresh deck, so the last hand of the previous round may hold the same card codes)
      const ps = publicState(st, new Set()); if (ps.d.last && ps.d.last.ri !== d.ri) ps.d.last = null;
      ps.rounds = ps.d.rounds = [];
      const pub = JSON.stringify(ps);
      for (const p of st.playerIds) for (const c of privateState(st, 'u-' + p).hand) assert.ok(!pub.includes('"' + c + '"'), 'leaked ' + c);
      checksOfSecrecy++;
      const legal = legalCards(hand, d.trick), illegal = hand.find(c => !legal.includes(c));
      if (illegal) refused(() => act(st, uid, { type: 'play', c: illegal }), 'must_follow');
      refused(() => act(st, uid, { type: 'play', c: 'ZZ9' }), 'not_in_hand');
      act(st, uid, { type: 'play', c: legal[Math.floor(rnd() * legal.length)] });
    }
  }
  return checksOfSecrecy;
}

test('full games for 2 to 10 players, 1 and 2 decks, with illegal moves refused along the way', () => {
  let games = 0;
  for (const [n, decks] of [[2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1], [10, 1], [3, 2], [4, 2], [6, 2]]) {
    for (let k = 0; k < 2; k++) {
      const st = seatedTable(n, decks);
      assert.ok(playOut(st) > 0);
      assert.equal(st.status, 'ended');
      const rec = gameRecordPatch(st);
      assert.equal(rec.status, 'done');
      assert.equal(rec.rounds.length, roundCount(n, decks));
      rec.rounds.forEach(r => {
        assert.equal(Object.values(r.won).reduce((a, b) => a + b, 0), r.cards);
        assert.notEqual(Object.values(r.bids).reduce((a, b) => a + b, 0), r.cards);
      });
      games++;
    }
  }
  assert.equal(games, 22);
});

test('lobby rules: only the linked person sits, nobody starts until every seat is taken', () => {
  const st = newTable('g', 'party', { playerIds: ['a', 'b'], online: { host: 'u-a' } });
  refused(() => act(st, 'u-a', { type: 'sit', pid: 'a' }, { claimedBy: 'someone-else' }), 'not_you');
  act(st, 'u-a', { type: 'sit', pid: 'a' }, { claimedBy: 'u-a' });
  refused(() => act(st, 'u-a', { type: 'sit', pid: 'b' }, { claimedBy: 'u-a' }), 'seated');
  refused(() => act(st, 'u-a', { type: 'start' }), 'empty_seats');
  refused(() => act(st, 'u-b', { type: 'start' }), 'not_seated');
  act(st, 'u-b', { type: 'sit', pid: 'b' }, { claimedBy: 'u-b' });
  act(st, 'u-b', { type: 'start' });
  assert.equal(st.status, 'play');
  assert.equal(derive(st).phase, 'bid');
  refused(() => act(st, 'u-a', { type: 'leave' }), 'started');
  refused(() => act(st, 'u-x', { type: 'bid', v: 0 }), 'not_seated');
});

test('ending early keeps finished rounds; with none it cancels', () => {
  const st = seatedTable(3);
  act(st, 'u-p0', { type: 'start' });
  refused(() => act(st, 'u-zz', { type: 'end' }, { leaderUser: 'u-p1' }), 'not_allowed');
  act(st, 'u-p1', { type: 'end' }, { leaderUser: 'u-p1' });
  assert.equal(st.status, 'cancelled');
  assert.equal(gameRecordPatch(st).status, 'deleted');

  const st2 = seatedTable(3); act(st2, 'u-p0', { type: 'start' });
  // finish round 1 (1 card each)
  while (derive(st2).rounds.length < 1) {
    const d = derive(st2);
    if (d.phase === 'bid') { let v = 0; if (v === d.forbidden) v = 1; act(st2, 'u-' + d.turn, { type: 'bid', v }); }
    else act(st2, 'u-' + d.turn, { type: 'play', c: legalCards(privateState(st2, 'u-' + d.turn).hand, d.trick)[0] });
  }
  act(st2, 'u-p0', { type: 'end' }, {});
  const rec = gameRecordPatch(st2);
  assert.equal(rec.status, 'done');
  assert.equal(rec.rounds.length, 1);
});

test('a player sees only their own cards', () => {
  const st = seatedTable(4); act(st, 'u-p0', { type: 'start' });
  const mine = privateState(st, 'u-p1'), theirs = privateState(st, 'u-p2');
  assert.equal(mine.pid, 'p1');
  assert.equal(mine.hand.length, 1);
  assert.notDeepEqual(mine.hand, theirs.hand);
  assert.deepEqual(privateState(st, 'u-spectator'), { pid: null, hand: [] });
});
