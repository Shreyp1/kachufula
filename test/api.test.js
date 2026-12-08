import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1 } from './fake-d1.js';
import { migrate } from '../src/schema.js';
import { readData, writeDoc, deleteDoc, importExport, HttpError, getInvite, stopInvites, inviteInfo, joinInvite, removeMember } from '../src/api.js';

const T = 1794000000000;
export function sampleExport() {
  const players = {
    pa: { name: 'Asha', color: 0, createdAt: T, claimedBy: 'claude-user-1', photo: 'data:image/jpeg;base64,AAAA' },
    pb: { name: 'Bhavya', color: 1, createdAt: T, claimedBy: null },
    pc: { name: 'Chirag', color: 2, createdAt: T, claimedBy: 'claude-user-3' },
    pd: { name: 'Dev', color: 3, createdAt: T },
  };
  const parties = {
    p1: { name: 'Codenames', memberIds: ['pa', 'pb', 'pc', 'pd'], leaderId: 'pa', leaderUser: 'claude-user-1', leaderSince: T, createdAt: T },
    p2: { name: 'Coorg', memberIds: ['pa', 'pb', 'pc'], createdAt: T + 5 },
  };
  const round = (bids, won) => ({ cards: 2, bids, won, made: Object.fromEntries(Object.keys(bids).map(p => [p, bids[p] === won[p]])) });
  const games = {
    g1: { partyId: 'p1', playerIds: ['pa', 'pb', 'pc'], status: 'done', kind: 'tracked', decks: 1, trump: true, rounds: [round({ pa: 1, pb: 0, pc: 0 }, { pa: 1, pb: 1, pc: 0 })], startedAt: T, endedAt: T + 100, scores: { pa: 11, pb: 0, pc: 10 } },
    g2: { partyId: 'p1', playerIds: ['pa', 'pd'], status: 'done', kind: 'manual', scores: { pa: 120, pd: 98 }, rounds: [], startedAt: T + 200, endedAt: T + 200 },
    g3: { partyId: 'p2', playerIds: ['pa', 'pb'], status: 'deleted', prevStatus: 'done', deletedAt: T + 300, kind: 'tracked', rounds: [], startedAt: T },
    g4: { partyId: 'p2', playerIds: ['pa', 'pb', 'pc'], status: 'done', kind: 'online', rounds: [], online: { state: 'ended' }, startedAt: T, endedAt: T + 50 },
    g5: { partyId: 'p2', playerIds: ['pa', 'pb'], status: 'live', kind: 'online', rounds: [], online: { state: 'play' } },
  };
  return { app: 'judgement-scorebook', version: 1, exportedAt: T, players, parties, games };
}

async function fresh() {
  const db = fakeD1();
  await migrate(db);
  const now = Date.now();
  for (const u of ['me', 'friend', 'stranger']) db.raw.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)').run(u, u, '', '', now, now);
  return db;
}
const code = async (p, expected) => { await assert.rejects(p, e => e instanceof HttpError && e.code === expected); };

test('import brings every party, player and game across unchanged, minus old account links', async () => {
  const db = await fresh(), exp = sampleExport();
  const res = await importExport(db, 'me', exp);
  assert.deepEqual(res, { ok: true, parties: 2, players: 4, games: 4, skipped: 1 });
  const d = await readData(db, 'me');
  assert.deepEqual(Object.keys(d.parties).sort(), ['p1', 'p2']);
  assert.deepEqual(Object.keys(d.players).sort(), ['pa', 'pb', 'pc', 'pd']);
  assert.deepEqual(Object.keys(d.games).sort(), ['g1', 'g2', 'g3', 'g4']);
  for (const [id, g] of Object.entries(d.games)) assert.deepEqual({ ...g, id: undefined }, { ...exp.games[id], id: undefined }, id);
  for (const [id, p] of Object.entries(d.players)) assert.deepEqual(p, { ...exp.players[id], claimedBy: null, id }, id);
  assert.equal(d.parties.p1.leaderUser, null);
  assert.equal(d.parties.p1.leaderId, 'pa');
  assert.deepEqual(d.members.p1, [{ uid: 'me', role: 'leader' }]);
  await code(importExport(db, 'me', exp), 'already_imported');
});

test('a party is invisible to people outside it', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  const d = await readData(db, 'stranger');
  assert.deepEqual([Object.keys(d.parties), Object.keys(d.games), Object.keys(d.players)], [[], [], []]);
  await code(writeDoc(db, 'stranger', 'games', 'gx', { partyId: 'p1', status: 'live', kind: 'tracked', playerIds: [] }), 'forbidden');
  await code(writeDoc(db, 'stranger', 'parties', 'p1', { name: 'Mine now' }), 'forbidden');
  await code(writeDoc(db, 'stranger', 'players', 'pa', { name: 'Hacked' }), 'forbidden');
});

test('linking yourself to the leader player makes you the party leader', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  const pa = (await readData(db, 'me')).players.pa;
  await writeDoc(db, 'me', 'players', 'pa', { ...pa, claimedBy: 'me' });
  const d = await readData(db, 'me');
  assert.equal(d.players.pa.claimedBy, 'me');
  assert.equal(d.parties.p1.leaderUser, 'me');
  assert.equal(d.parties.p2.leaderUser, null);
});

test('only you can link or unlink yourself, and only to one player', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  db.raw.prepare("INSERT INTO members VALUES ('p1', 'friend', 'member', 1)").run();
  const { players } = await readData(db, 'me');
  await code(writeDoc(db, 'friend', 'players', 'pb', { ...players.pb, claimedBy: 'me' }), 'not_yours');
  await writeDoc(db, 'friend', 'players', 'pb', { ...players.pb, claimedBy: 'friend' });
  await code(writeDoc(db, 'me', 'players', 'pb', { ...players.pb, claimedBy: null }), 'not_yours');
  await code(writeDoc(db, 'friend', 'players', 'pc', { ...players.pc, claimedBy: 'friend' }), 'already_linked');
  await writeDoc(db, 'friend', 'players', 'pb', { ...players.pb, claimedBy: null });
  await writeDoc(db, 'friend', 'players', 'pc', { ...players.pc, claimedBy: 'friend' });
});

test('once a party has a leader, only the leader changes finished games', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  db.raw.prepare("INSERT INTO members VALUES ('p1', 'friend', 'member', 1)").run();
  const before = await readData(db, 'friend');
  const g1 = before.games.g1;
  // No leader account yet: anyone in the party may correct it, as in the original app.
  await writeDoc(db, 'friend', 'games', 'g1', { ...g1, endedAt: T + 1 });
  await writeDoc(db, 'me', 'players', 'pa', { ...before.players.pa, claimedBy: 'me' });
  await code(writeDoc(db, 'friend', 'games', 'g1', { ...g1, endedAt: T + 2 }), 'leader_only');
  await code(deleteDoc(db, 'friend', 'games', 'g1'), 'leader_only');
  await writeDoc(db, 'me', 'games', 'g1', { ...g1, endedAt: T + 3 });
  // Live games stay open to every member.
  await writeDoc(db, 'friend', 'games', 'g9', { partyId: 'p1', status: 'live', kind: 'tracked', playerIds: ['pa', 'pb'], rounds: [] });
  await writeDoc(db, 'friend', 'games', 'g9', { partyId: 'p1', status: 'done', kind: 'tracked', playerIds: ['pa', 'pb'], rounds: [] });
  await code(writeDoc(db, 'friend', 'parties', 'p1', { ...before.parties.p1, leaderId: 'pb', leaderUser: 'friend' }), 'leader_only');
});

test('a new party makes its creator the leader member; parties with games cannot be deleted', async () => {
  const db = await fresh();
  await writeDoc(db, 'friend', 'players', 'x1', { name: 'Xi', color: 0, claimedBy: 'friend' });
  await writeDoc(db, 'friend', 'parties', 'np', { name: 'Hostel', memberIds: ['x1'], createdAt: T });
  const d = await readData(db, 'friend');
  assert.deepEqual(d.members.np, [{ uid: 'friend', role: 'leader' }]);
  assert.ok(d.players.x1);
  await writeDoc(db, 'friend', 'games', 'ng', { partyId: 'np', status: 'done', kind: 'manual', playerIds: ['x1'], scores: { x1: 5 } });
  await code(deleteDoc(db, 'friend', 'parties', 'np'), 'has_games');
  await deleteDoc(db, 'friend', 'games', 'ng');
  await deleteDoc(db, 'friend', 'parties', 'np');
  assert.deepEqual(Object.keys((await readData(db, 'friend')).parties), []);
});

test('syncing with since returns only changes and deletions', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  const first = await readData(db, 'me');
  await new Promise(r => setTimeout(r, 5));
  const g2 = first.games.g2;
  await writeDoc(db, 'me', 'games', 'g2', { ...g2, scores: { pa: 121, pd: 98 } });
  await deleteDoc(db, 'me', 'games', 'g3');
  const next = await readData(db, 'me', first.now);
  assert.deepEqual(Object.keys(next.games), ['g2']);
  assert.equal(next.games.g2.scores.pa, 121);
  assert.deepEqual(next.deleted, [{ coll: 'games', id: 'g3' }]);
  assert.deepEqual(Object.keys(next.parties), []);
});

test('bad input is refused', async () => {
  const db = await fresh();
  await code(importExport(db, 'me', { hello: 1 }), 'bad_export');
  await code(writeDoc(db, 'me', 'parties', 'bad id!', { name: 'x' }), 'bad_id');
  await code(writeDoc(db, 'me', 'parties', 'p', { name: '' }), 'bad_body');
  await code(writeDoc(db, 'me', 'players', 'big', { name: 'x', photo: 'a'.repeat(500000) }), 'too_large');
});

test('a live online game can be created but then only its table server writes it', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  const g = { partyId: 'p1', playerIds: ['pa', 'pb'], status: 'live', kind: 'online', rounds: [], online: { state: 'lobby', host: 'me' } };
  await writeDoc(db, 'me', 'games', 'og', g);
  await code(writeDoc(db, 'me', 'games', 'og', { ...g, rounds: [{ cards: 1 }] }), 'table_owned');
});

test('a join link lets a friend in, and only then do they see the party', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  await code(inviteInfo(db, 'friend', 'nope123456'), 'invite_gone');
  const { code: c } = await getInvite(db, 'me', 'p1');
  assert.match(c, /^[a-z0-9]{10}$/);
  assert.equal((await getInvite(db, 'me', 'p1')).code, c, 'same link until a fresh one is asked for');
  assert.deepEqual(Object.keys((await readData(db, 'friend')).parties), []);
  const info = await inviteInfo(db, 'friend', c);
  assert.deepEqual([info.name, info.members, info.already], ['Codenames', 1, false]);
  assert.equal((await joinInvite(db, 'friend', c)).partyId, 'p1');
  const d = await readData(db, 'friend');
  assert.deepEqual(Object.keys(d.parties), ['p1']);
  assert.ok(d.players.pa && d.games.g1);
  assert.deepEqual(d.partyIds, ['p1']);
  assert.ok(!('p2' in d.parties), 'other parties stay private');
  assert.deepEqual(d.invites, { p1: c }, 'with no leader account yet, every member may share the link');
});

test('a fresh link replaces the old one; turning links off stops joining', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  const a = (await getInvite(db, 'me', 'p1')).code, b = (await getInvite(db, 'me', 'p1', true)).code;
  assert.notEqual(a, b);
  await code(joinInvite(db, 'friend', a), 'invite_gone');
  await stopInvites(db, 'me', 'p1');
  await code(joinInvite(db, 'friend', b), 'invite_gone');
});

test('with a leader, only the leader invites and removes; anyone can leave; the leader must hand over first', async () => {
  const db = await fresh();
  await importExport(db, 'me', sampleExport());
  const pa = (await readData(db, 'me')).players.pa;
  await writeDoc(db, 'me', 'players', 'pa', { ...pa, claimedBy: 'me' }); // me becomes leader of p1
  await joinInvite(db, 'friend', (await getInvite(db, 'me', 'p1')).code);
  await joinInvite(db, 'stranger', (await getInvite(db, 'me', 'p1')).code);
  await code(getInvite(db, 'friend', 'p1'), 'leader_only');
  await code(removeMember(db, 'friend', 'p1', 'stranger'), 'leader_only');
  assert.ok('p1' in (await readData(db, 'me')).invites);
  assert.deepEqual((await readData(db, 'friend')).invites, {});
  await removeMember(db, 'me', 'p1', 'stranger');
  assert.deepEqual(Object.keys((await readData(db, 'stranger')).parties), []);
  await removeMember(db, 'friend', 'p1', 'friend');
  assert.deepEqual((await readData(db, 'friend')).partyIds, []);
  await code(removeMember(db, 'me', 'p1', 'me'), 'leader_leaving');
});
