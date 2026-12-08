/* The rules of one online table, kept free of any server code so they can be tested directly.
   A table's whole state is one JSON object; every change goes through `act` or `dealNext`.

   State
     status    'lobby' -> 'play' -> 'ended' (or 'cancelled')
     seats     { playerId: userId | null }       who sits where
     moves     { playerId: { bids: {round: n}, plays: {round: [card, ...]} } }
     deals     { round: { playerId: [card, ...] } } every hand ever dealt (never sent to other players)
   Everything else a phone needs (whose turn, the hand on the table, hands won, scores) is worked out
   from `moves` and `deals` by the shared rules engine, exactly as the original app did. */
import { deriveOnline, dealHands, legalCards, handLeft, gameScores, pointsFor } from './rules.js';

export const DEAL_DELAY_MS = 3800;

export function newTable(gid, partyId, game) {
  const playerIds = Array.isArray(game.playerIds) ? game.playerIds.slice() : [];
  return {
    gid, partyId, playerIds,
    decks: game.decks === 2 ? 2 : 1,
    trump: game.trump !== false,
    trumpOrder: Array.isArray(game.trumpOrder) ? game.trumpOrder.slice() : ['S', 'D', 'C', 'H'],
    reveal: game.reveal === 'end' ? 'end' : 'live',
    host: (game.online && game.online.host) || null,
    status: 'lobby',
    seats: Object.fromEntries(playerIds.map(p => [p, null])),
    moves: Object.fromEntries(playerIds.map(p => [p, { bids: {}, plays: {} }])),
    deals: {},
    startedAt: null, endedAt: null, savedRounds: 0,
  };
}

const view = st => ({ playerIds: st.playerIds, decks: st.decks, trump: st.trump, trumpOrder: st.trumpOrder });
export const derive = st => deriveOnline(view(st), st.moves, st.deals);
export const seatOf = (st, uid) => (uid && st.playerIds.find(p => st.seats[p] === uid)) || null;

class Refused extends Error { constructor(code, message) { super(message); this.code = code; } }
const no = (code, message) => { throw new Refused(code, message); };

/**
 * Applies one action from one user. `ctx` carries facts looked up outside: the player's linked
 * user (for `sit`) and the party leader (for `end`, `cancel`, `reveal`).
 * Returns what changed: { save: bool, alarm: ms | null }. Throws Refused for a move that isn't allowed.
 */
export function act(st, uid, msg, ctx = {}, now = Date.now()) {
  const me = seatOf(st, uid);
  const type = msg && msg.type;

  if (type === 'sit') {
    if (st.status !== 'lobby') no('started', 'The game has already started.');
    const pid = msg.pid;
    if (!st.playerIds.includes(pid)) no('bad_seat', 'That seat isn’t at this table.');
    if (me) no('seated', 'You already have a seat.');
    if (st.seats[pid] && st.seats[pid] !== uid) no('taken', 'That seat is taken.');
    if (ctx.claimedBy !== uid) no('not_you', 'Only the person linked to this player can take the seat.');
    st.seats[pid] = uid;
    return { save: false, alarm: null };
  }
  if (type === 'leave') {
    if (st.status !== 'lobby') no('started', 'The game has already started.');
    if (me) st.seats[me] = null;
    return { save: false, alarm: null };
  }
  if (type === 'start') {
    if (st.status !== 'lobby') no('started', 'The game has already started.');
    if (!me) no('not_seated', 'Take a seat first.');
    if (!st.playerIds.every(p => st.seats[p])) no('empty_seats', 'Everyone needs a seat first.');
    st.status = 'play'; st.startedAt = now;
    dealNext(st);
    return { save: true, alarm: null };
  }
  if (type === 'end' || type === 'cancel' || type === 'reveal') {
    const allowed = st.host === uid || ctx.leaderUser === uid || (!ctx.leaderUser && !!me);
    if (!allowed) no('not_allowed', 'Only the host or the party leader can do that.');
    if (type === 'reveal') { st.reveal = st.reveal === 'live' ? 'end' : 'live'; return { save: true, alarm: null }; }
    if (st.status === 'ended' || st.status === 'cancelled') return { save: false, alarm: null };
    st.status = type === 'end' && derive(st).rounds.length ? 'ended' : 'cancelled';
    st.endedAt = now;
    return { save: true, alarm: null };
  }

  if (type !== 'bid' && type !== 'play') no('unknown', 'Unknown action.');
  if (st.status !== 'play') no('not_playing', 'The game isn’t being played right now.');
  if (!me) no('not_seated', 'Only players at the table can move.');
  const d = derive(st);

  if (type === 'bid') {
    if (d.phase !== 'bid') no('not_bidding', 'It isn’t time to bid.');
    if (d.turn !== me) no('not_your_turn', 'It isn’t your turn.');
    const v = msg.v;
    if (!Number.isInteger(v) || v < 0 || v > d.m) no('bad_bid', 'That bid isn’t possible.');
    if (v === d.forbidden) no('hook', `You bid last, so you can’t say ${v}.`);
    st.moves[me].bids[d.ri] = v;
  } else {
    if (d.phase !== 'play') no('not_playing', 'It isn’t time to play a card.');
    if (d.turn !== me) no('not_your_turn', 'It isn’t your turn.');
    const played = st.moves[me].plays[d.ri] || [];
    if (played.length !== d.t) no('out_of_step', 'That move doesn’t fit the table. Refresh and try again.');
    const left = handLeft(st.deals[d.ri][me], played);
    if (!left.includes(msg.c)) no('not_in_hand', 'That card isn’t in your hand.');
    if (!legalCards(left, d.trick).includes(msg.c)) no('must_follow', 'You have to follow the suit that was led.');
    st.moves[me].plays[d.ri] = [...played, msg.c];
  }
  return afterMove(st, now, ctx.dealDelay || DEAL_DELAY_MS);
}

function afterMove(st, now, delay) {
  const d = derive(st);
  if (d.phase === 'over') { st.status = 'ended'; st.endedAt = now; return { save: true, alarm: null }; }
  const roundDone = d.rounds.length > st.savedRounds;
  return { save: roundDone, alarm: d.phase === 'deal' ? now + delay : null };
}

/** Deals the next round if one is due. Returns true if cards were dealt. */
export function dealNext(st) {
  if (st.status !== 'play') return false;
  const d = derive(st);
  if (d.phase !== 'deal') return false;
  st.deals[d.ri] = dealHands(d.order, d.m, st.decks);
  return true;
}

/** What every phone at the table may see. Never contains anyone's cards except those already played. */
export function publicState(st, onlineUids) {
  const d = derive(st);
  const { rounds } = d;
  const seats = Object.fromEntries(st.playerIds.map(p => [p, { taken: !!st.seats[p], online: !!st.seats[p] && onlineUids.has(st.seats[p]) }]));
  const out = {
    gid: st.gid, status: st.status, reveal: st.reveal, host: st.host, playerIds: st.playerIds, decks: st.decks,
    trump: st.trump, trumpOrder: st.trumpOrder, seats, rounds,
    scores: st.reveal === 'live' || st.status !== 'play' ? gameScores({ playerIds: st.playerIds, rounds }) : null,
    d: {
      phase: d.phase, ri: d.ri, m: d.m, total: d.total, n: d.n, order: d.order, trump: d.trump, dealer: d.dealer,
      bids: d.bids, won: d.won, trick: d.trick, t: d.t, leader: d.leader, last: d.last, turn: d.turn,
      forbidden: d.forbidden, finisher: d.finisher, rounds,
    },
  };
  return out;
}

/** What one person sees on top of the public state: their seat and the cards still in their hand. */
export function privateState(st, uid) {
  const pid = seatOf(st, uid);
  if (!pid || st.status !== 'play') return { pid, hand: [] };
  const d = derive(st);
  if (d.phase !== 'bid' && d.phase !== 'play') return { pid, hand: [] };
  const hand = st.deals[d.ri] && st.deals[d.ri][pid];
  return { pid, hand: hand ? handLeft(hand, st.moves[pid].plays[d.ri] || []) : [] };
}

/** The scorebook record for this game, in the original app's format. */
export function gameRecordPatch(st) {
  const rounds = derive(st).rounds;
  const patch = { rounds, scores: gameScores({ playerIds: st.playerIds, rounds }), reveal: st.reveal, online: { state: st.status === 'lobby' ? 'lobby' : st.status === 'play' ? 'play' : 'ended', host: st.host } };
  if (st.status === 'play') patch.startedAt = st.startedAt;
  if (st.status === 'ended') Object.assign(patch, { status: 'done', endedAt: st.endedAt });
  if (st.status === 'cancelled') Object.assign(patch, { status: 'deleted', prevStatus: 'live', deletedAt: st.endedAt });
  return patch;
}

export { Refused, pointsFor };
