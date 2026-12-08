/* Judgement rules, shared by the table server and the app. Copied from the original app's tested engine. */
/* ---------- game rules ---------- */
const SUIT_MAP = {S:{s:'♠',n:'Spades',red:false}, D:{s:'♦',n:'Diamonds',red:true}, C:{s:'♣',n:'Clubs',red:false}, H:{s:'♥',n:'Hearts',red:true}};
const DEFAULT_TRUMP = ['S','D','C','H'];
const SUITS = DEFAULT_TRUMP.map(k => SUIT_MAP[k]);
const validOrder = o => Array.isArray(o) && o.length === 4 && DEFAULT_TRUMP.every(k => o.includes(k));
const trumpFor = (g, i) => SUIT_MAP[(validOrder(g.trumpOrder) ? g.trumpOrder : DEFAULT_TRUMP)[i % 4]];
/* A game uses 1 or 2 full decks (52 or 104 cards). Games saved before this option count as 1 deck. */
const decksOf = g => g && g.decks === 2 ? 2 : 1;
const maxPlayers = d => 13 * d;
const maxCards = (n, d = 1) => Math.floor(52 * d / n);
const roundCount = (n, d = 1) => 2 * maxCards(n, d);
const cardsFor = (n, i, d = 1) => { const K = maxCards(n, d); return i < K ? i + 1 : 2 * K - i; };
const bidOrder = (ids, i) => { const n = ids.length, s = i % n; return ids.map((_, k) => ids[(s + k) % n]); };
const pointsFor = (bid, made) => made ? (bid === 0 ? 10 : 11 * bid) : 0;

function gameScores(g){
  if (g.kind === 'manual') { const o = {}; for (const [k,v] of Object.entries(g.scores || {})) o[k] = +v || 0; return o; }
  const t = {}; (g.playerIds || []).forEach(p => t[p] = 0);
  (g.rounds || []).forEach(r => (g.playerIds || []).forEach(p => {
    if (r.bids && r.bids[p] != null) t[p] += pointsFor(r.bids[p], !!(r.made && r.made[p]));
  }));
  return t;
}
function rankList(scores){
  const arr = Object.entries(scores).map(([pid, score]) => ({pid, score: +score || 0})).sort((a,b) => b.score - a.score);
  arr.forEach((e, i) => { e.rank = (i > 0 && e.score === arr[i-1].score) ? arr[i-1].rank : i + 1; });
  return arr;
}
/* Returns an error message, or null when the outcome is possible. */
function validateResult(order, bids, made, m){
  if (order.every(p => made[p])) return 'Everyone can’t make their bid — total bids never equal the cards dealt.';
  const sumMade = order.filter(p => made[p]).reduce((s,p) => s + bids[p], 0);
  if (sumMade > m) return `Those bids add up to ${sumMade}, but only ${m} ${m===1?'hand was':'hands were'} played.`;
  const left = m - sumMade;
  const missedZero = order.filter(p => !made[p] && bids[p] === 0).length;
  if (left < missedZero) return `A missed 0 bid means that player won a hand, but only ${left} ${left===1?'hand is':'hands are'} left over.`;
  return null;
}


/* ---------- online play: rules engine (ENGINE START) ---------- */
/* Cards are 3-letter codes: rank, suit, deck copy (0 or 1), e.g. "QH0", "TS1" (T = 10). */
const RANKS = '23456789TJQKA';
const cRank = c => RANKS.indexOf(c[0]);
const cSuit = c => c[1];
const rankLabel = c => c[0] === 'T' ? '10' : c[0];
const trumpKey = (g, i) => (validOrder(g.trumpOrder) ? g.trumpOrder : DEFAULT_TRUMP)[i % 4];
function makeDeck(D){ const a = []; for (let d = 0; d < D; d++) for (const s of 'SHCD') for (const r of RANKS) a.push(r + s + d); return a; }
function shuffleDeck(a){
  const r = new Uint32Array(a.length);
  try { crypto.getRandomValues(r); } catch(e){ for (let i = 0; i < r.length; i++) r[i] = Math.floor(Math.random() * 4294967296); }
  for (let i = a.length - 1; i > 0; i--){ const j = r[i] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/* Deals m cards to each player, one at a time, starting with the first bidder. */
function dealHands(order, m, D){
  const deck = shuffleDeck(makeDeck(D)), hands = {};
  order.forEach(p => hands[p] = []);
  for (let k = 0; k < m; k++) order.forEach((p, i) => hands[p].push(deck[k * order.length + i]));
  return hands;
}
/* Highest trump wins; otherwise the highest card of the suit led. With two decks, the first of two identical cards wins. */
function trickWinner(trick, trump){
  let best = trick[0];
  for (const t of trick.slice(1)){
    const bs = cSuit(best.c), ts = cSuit(t.c);
    if (ts === bs ? cRank(t.c) > cRank(best.c) : ts === trump) best = t;
  }
  return best.p;
}
/* Players must follow the suit led when they can; otherwise any card is allowed. */
function legalCards(hand, trick){
  if (!trick.length) return hand.slice();
  const led = cSuit(trick[0].c), follow = hand.filter(c => cSuit(c) === led);
  return follow.length ? follow : hand.slice();
}
/* Cards still in hand: the dealt hand minus the cards already played this round. */
function handLeft(hand, played){
  const left = hand.slice();
  (played || []).forEach(c => { const i = left.indexOf(c); if (i >= 0) left.splice(i, 1); });
  return left;
}
const SUIT_SORT = {S: 0, H: 1, C: 2, D: 3};
function sortHand(hand, trump){
  const so = s => s === trump ? -1 : SUIT_SORT[s];
  return hand.slice().sort((a, b) => so(cSuit(a)) - so(cSuit(b)) || cRank(b) - cRank(a) || a.localeCompare(b));
}
/* Replays the table from each player's own record of bids and cards played. Every phone runs this on the
   same data, so everyone agrees on whose turn it is without anyone storing it. A bid or card that breaks
   the order or the rules is treated as not made yet. */
function deriveOnline(g, seats, deals){
  const ids = g.playerIds, n = ids.length, D = decksOf(g), total = roundCount(n, D);
  const out = {rounds: [], total, n, finisher: null};
  let prevLast = null;
  for (let ri = 0; ri < total; ri++){
    const m = cardsFor(n, ri, D), order = bidOrder(ids, ri), trump = g.trump ? trumpKey(g, ri) : null;
    const base = {ri, m, order, trump, dealer: order[n - 1], bids: {}, won: {}, trick: [], t: 0, last: prevLast, turn: null, forbidden: null};
    ids.forEach(p => base.won[p] = 0);
    if (!deals[ri]) return Object.assign(out, base, {phase: 'deal'});
    let sum = 0;
    for (let k = 0; k < n; k++){
      const p = order[k], s = seats[p], raw = s && s.bids ? s.bids[ri] : undefined, isLast = k === n - 1;
      const forbidden = isLast && m - sum >= 0 ? m - sum : null;
      if (!(Number.isInteger(raw) && raw >= 0 && raw <= m && raw !== forbidden)) return Object.assign(out, base, {phase: 'bid', turn: p, forbidden});
      base.bids[p] = raw; sum += raw;
    }
    let leader = order[0];
    for (let t = 0; t < m; t++){
      const start = ids.indexOf(leader), trick = [];
      for (let k = 0; k < n; k++){
        const p = ids[(start + k) % n], s = seats[p], arr = s && s.plays ? s.plays[ri] : null, c = Array.isArray(arr) ? arr[t] : undefined;
        if (typeof c !== 'string') return Object.assign(out, base, {phase: 'play', turn: p, trick, t, leader});
        trick.push({p, c});
      }
      const w = trickWinner(trick, trump);
      base.won[w]++; leader = w;
      base.last = prevLast = {cards: trick, winner: w, t, ri};
    }
    const made = {}; ids.forEach(p => made[p] = base.won[p] === base.bids[p]);
    out.rounds.push({cards: m, bids: Object.assign({}, base.bids), won: Object.assign({}, base.won), made});
    out.finisher = prevLast.cards[n - 1].p;
  }
  return Object.assign(out, {phase: 'over', ri: total, last: prevLast});
}


export {
  SUIT_MAP,
  DEFAULT_TRUMP,
  validOrder,
  trumpFor,
  decksOf,
  maxPlayers,
  maxCards,
  roundCount,
  cardsFor,
  bidOrder,
  pointsFor,
  gameScores,
  rankList,
  validateResult,
  RANKS,
  cRank,
  cSuit,
  rankLabel,
  trumpKey,
  makeDeck,
  shuffleDeck,
  dealHands,
  trickWinner,
  legalCards,
  handLeft,
  sortHand,
  deriveOnline,
};
