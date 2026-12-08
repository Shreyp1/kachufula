/* The scorebook API. Every party, player and game is a JSON document in the same shape the
   original app used; the server decides who may read and change each one.

   Rules
   - A party is visible only to its members (the `members` table).
   - Games belong to one party and are visible to that party's members.
   - A player is visible to members of any party whose roster lists them, and to the user who
     created them or is linked to them ("This is me").
   - Once a party has a leader account, only that leader may change or delete a finished game,
     restore one from Recently Deleted, or hand leadership over.
   - A user may link only themselves to an unlinked player, and unlink only themselves. */

export class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new HttpError(status, code, message); };

const COLLS = new Set(['parties', 'players', 'games']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DOC = 400_000; // bytes of JSON; a player photo is at most ~60 KB
const parse = text => { try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const clean = obj => { const o = { ...obj }; delete o.id; return o; };

export async function myPartyIds(db, uid) {
  const { results } = await db.prepare('SELECT party_id FROM members WHERE user_id = ?1').bind(uid).all();
  return results.map(r => r.party_id);
}

const placeholders = (n, from = 2) => Array.from({ length: n }, (_, i) => '?' + (i + from)).join(',');

/** Everything this user may see, or only what changed after `since` (milliseconds). */
export async function readData(db, uid, since = 0) {
  const now = Date.now();
  const partyIds = await myPartyIds(db, uid);
  const inParties = partyIds.length ? placeholders(partyIds.length) : null;
  const out = { now, parties: {}, players: {}, games: {}, members: {}, users: {}, deleted: [] };

  if (inParties) {
    const parties = await db.prepare(`SELECT id, data, updated_at FROM parties WHERE updated_at > ?1 AND id IN (${inParties})`)
      .bind(since, ...partyIds).all();
    for (const r of parties.results) out.parties[r.id] = { ...parse(r.data), id: r.id };

    const games = await db.prepare(`SELECT id, data FROM games WHERE updated_at > ?1 AND party_id IN (${inParties})`)
      .bind(since, ...partyIds).all();
    for (const r of games.results) out.games[r.id] = { ...parse(r.data), id: r.id };

    const members = await db.prepare(
      `SELECT m.party_id, m.user_id, m.role, u.name, u.photo FROM members m JOIN users u ON u.id = m.user_id WHERE m.party_id IN (${placeholders(partyIds.length, 1)})`
    ).bind(...partyIds).all();
    for (const r of members.results) {
      (out.members[r.party_id] = out.members[r.party_id] || []).push({ uid: r.user_id, role: r.role });
      out.users[r.user_id] = { name: r.name, photo: r.photo };
    }
  }

  const players = await db.prepare(
    `SELECT id, data FROM players WHERE updated_at > ?1 AND (user_id = ?2 OR created_by = ?2${
      inParties ? ` OR id IN (SELECT player_id FROM party_players WHERE party_id IN (${placeholders(partyIds.length, 3)}))` : ''})`
  ).bind(since, uid, ...partyIds).all();
  for (const r of players.results) out.players[r.id] = { ...parse(r.data), id: r.id };

  if (since > 0) {
    const gone = await db.prepare('SELECT coll, id, party_id FROM tombstones WHERE deleted_at > ?1').bind(since).all();
    out.deleted = gone.results.filter(t => t.coll !== 'games' || partyIds.includes(t.party_id)).map(t => ({ coll: t.coll, id: t.id }));
  }
  const me = await db.prepare('SELECT name, photo FROM users WHERE id = ?1').bind(uid).first();
  if (me) out.users[uid] = { name: me.name, photo: me.photo };
  out.partyIds = partyIds;               // so phones can drop parties they were removed from
  out.invites = await myInvites(db, uid, partyIds);
  if (since > 0) {                       // member lists are small: always send them whole
    const all = await db.prepare(`SELECT m.party_id, m.user_id, m.role, u.name, u.photo FROM members m JOIN users u ON u.id = m.user_id WHERE m.party_id IN (${partyIds.length ? placeholders(partyIds.length, 1) : "''"})`).bind(...partyIds).all();
    out.members = {};
    for (const r of all.results) { (out.members[r.party_id] = out.members[r.party_id] || []).push({ uid: r.user_id, role: r.role }); out.users[r.user_id] = { name: r.name, photo: r.photo }; }
  }
  return out;
}

async function isMember(db, uid, partyId) {
  return !!(await db.prepare('SELECT 1 AS ok FROM members WHERE party_id = ?1 AND user_id = ?2').bind(partyId, uid).first());
}
async function getDoc(db, coll, id) {
  const r = await db.prepare(`SELECT * FROM ${coll} WHERE id = ?1`).bind(id).first();
  return r ? { row: r, data: parse(r.data) } : null;
}
async function canSeePlayer(db, uid, playerId) {
  const r = await db.prepare(
    `SELECT 1 AS ok FROM players p WHERE p.id = ?1 AND (p.user_id = ?2 OR p.created_by = ?2 OR EXISTS (
       SELECT 1 FROM party_players pp JOIN members m ON m.party_id = pp.party_id WHERE pp.player_id = p.id AND m.user_id = ?2))`
  ).bind(playerId, uid).first();
  return !!r;
}
/** The original app's rule: with a leader account set, only that account manages finished games. */
const canManage = (party, uid) => !party || !party.leaderUser || party.leaderUser === uid;

function rosterStatements(db, partyId, memberIds) {
  const ids = [...new Set((Array.isArray(memberIds) ? memberIds : []).filter(x => typeof x === 'string' && ID_RE.test(x)))];
  return [
    db.prepare('DELETE FROM party_players WHERE party_id = ?1').bind(partyId),
    ...ids.map(pid => db.prepare('INSERT OR IGNORE INTO party_players (party_id, player_id) SELECT ?1, id FROM players WHERE id = ?2').bind(partyId, pid)),
  ];
}

export async function writeDoc(db, uid, coll, id, body) {
  if (!COLLS.has(coll)) fail(404, 'not_found');
  if (!ID_RE.test(id)) fail(400, 'bad_id');
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'bad_body');
  const data = clean(body);
  const text = JSON.stringify(data);
  if (text.length > MAX_DOC) fail(413, 'too_large', 'That is too big to save.');
  const now = Date.now();
  const old = await getDoc(db, coll, id);

  if (coll === 'parties') {
    if (typeof data.name !== 'string' || !data.name.trim()) fail(400, 'bad_body', 'A party needs a name.');
    if (old) {
      if (!(await isMember(db, uid, id))) fail(403, 'forbidden');
      const was = old.data;
      if ((data.leaderUser || null) !== (was.leaderUser || null) || (data.leaderId || null) !== (was.leaderId || null)) {
        if (was.leaderUser && was.leaderUser !== uid) fail(403, 'leader_only', 'Only the party leader can change the leader.');
      }
      await db.batch([
        db.prepare('UPDATE parties SET name = ?2, data = ?3, updated_at = ?4, leader_player = ?5 WHERE id = ?1').bind(id, data.name.trim(), text, now, data.leaderId || null),
        ...rosterStatements(db, id, data.memberIds),
      ]);
    } else {
      if (data.leaderUser && data.leaderUser !== uid) data.leaderUser = null;
      await db.batch([
        db.prepare('INSERT INTO parties (id, name, leader_player, created_by, created_at, data, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?5)')
          .bind(id, data.name.trim(), data.leaderId || null, uid, now, JSON.stringify(data)),
        db.prepare("INSERT INTO members (party_id, user_id, role, joined_at) VALUES (?1, ?2, 'leader', ?3)").bind(id, uid, now),
        ...rosterStatements(db, id, data.memberIds),
      ]);
    }
    return { ok: true, updatedAt: now };
  }

  if (coll === 'players') {
    if (typeof data.name !== 'string' || !data.name.trim()) fail(400, 'bad_body', 'A player needs a name.');
    const claim = data.claimedBy || null;
    if (old) {
      if (!(await canSeePlayer(db, uid, id))) fail(403, 'forbidden');
      const had = old.data.claimedBy || null;
      if (claim !== had && !((had === null && claim === uid) || (had === uid && claim === null))) {
        fail(403, 'not_yours', 'Only that person can link or unlink this player.');
      }
    } else if (claim && claim !== uid) data.claimedBy = null;
    const userId = data.claimedBy || null;
    if (userId) {
      const other = await db.prepare('SELECT id FROM players WHERE user_id = ?1 AND id != ?2').bind(userId, id).first();
      if (other) fail(409, 'already_linked', 'You are already linked to another player. Unlink that one first.');
    }
    const stmts = [old
      ? db.prepare('UPDATE players SET name = ?2, color = ?3, photo = ?4, user_id = ?5, data = ?6, updated_at = ?7 WHERE id = ?1')
          .bind(id, data.name.trim(), Number.isInteger(data.color) ? data.color : 0, '', userId, JSON.stringify(data), now)
      : db.prepare('INSERT INTO players (id, name, color, photo, user_id, created_by, created_at, data, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?7)')
          .bind(id, data.name.trim(), Number.isInteger(data.color) ? data.color : 0, '', userId, uid, now, JSON.stringify(data))];
    // Linking yourself to the player who leads a party (an imported party has a leader player but no
    // leader account yet) makes you that party's leader account.
    if (userId === uid && (!old || !old.data.claimedBy)) {
      const led = await db.prepare(
        `SELECT p.id, p.data FROM parties p JOIN members m ON m.party_id = p.id AND m.user_id = ?1 WHERE p.leader_player = ?2`
      ).bind(uid, id).all();
      for (const r of led.results) {
        const pd = parse(r.data);
        if (!pd.leaderUser) { pd.leaderUser = uid; stmts.push(db.prepare('UPDATE parties SET data = ?2, updated_at = ?3 WHERE id = ?1').bind(r.id, JSON.stringify(pd), now)); }
      }
    }
    await db.batch(stmts);
    return { ok: true, updatedAt: now };
  }

  // games
  const partyId = data.partyId;
  if (typeof partyId !== 'string' || !(await isMember(db, uid, partyId))) fail(403, 'forbidden');
  const status = ['live', 'done', 'deleted'].includes(data.status) ? data.status : fail(400, 'bad_body', 'Unknown game status.');
  const kind = ['tracked', 'manual', 'online'].includes(data.kind) ? data.kind : 'tracked';
  if (old) {
    if (old.row.party_id !== partyId) fail(400, 'bad_body', 'A game can’t move to another party.');
    // A live online game is written only by its table server, which deals and keeps score.
    if (old.row.kind === 'online' && old.row.status === 'live') fail(409, 'table_owned', 'This game is being played at an online table.');
    const party = (await getDoc(db, 'parties', partyId))?.data;
    if (old.row.status !== 'live' && !canManage(party, uid)) fail(403, 'leader_only', 'Only the party leader can change finished games.');
    await db.prepare('UPDATE games SET kind = ?2, status = ?3, data = ?4, started_at = ?5, ended_at = ?6, deleted_at = ?7, updated_at = ?8 WHERE id = ?1')
      .bind(id, kind, status, text, data.startedAt || null, data.endedAt || null, data.deletedAt || null, now).run();
  } else {
    await db.prepare('INSERT INTO games (id, party_id, kind, status, data, started_at, ended_at, deleted_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
      .bind(id, partyId, kind, status, text, data.startedAt || null, data.endedAt || null, data.deletedAt || null, now).run();
  }
  return { ok: true, updatedAt: now };
}

export async function deleteDoc(db, uid, coll, id) {
  if (!COLLS.has(coll)) fail(404, 'not_found');
  const old = await getDoc(db, coll, id);
  if (!old) return { ok: true };
  const now = Date.now();
  if (coll === 'games') {
    if (!(await isMember(db, uid, old.row.party_id))) fail(403, 'forbidden');
    const party = (await getDoc(db, 'parties', old.row.party_id))?.data;
    if (old.row.status !== 'live' && !canManage(party, uid)) fail(403, 'leader_only', 'Only the party leader can delete finished games.');
    await db.batch([
      db.prepare('DELETE FROM games WHERE id = ?1').bind(id),
      db.prepare("INSERT OR REPLACE INTO tombstones (coll, id, party_id, deleted_at) VALUES ('games', ?1, ?2, ?3)").bind(id, old.row.party_id, now),
    ]);
  } else if (coll === 'parties') {
    if (!(await isMember(db, uid, id))) fail(403, 'forbidden');
    if (!canManage(old.data, uid)) fail(403, 'leader_only', 'Only the party leader can delete the party.');
    const any = await db.prepare('SELECT 1 AS x FROM games WHERE party_id = ?1 LIMIT 1').bind(id).first();
    if (any) fail(409, 'has_games', 'Only parties without any games can be deleted.');
    await db.batch([
      db.prepare('DELETE FROM party_players WHERE party_id = ?1').bind(id),
      db.prepare('DELETE FROM invites WHERE party_id = ?1').bind(id),
      db.prepare('DELETE FROM members WHERE party_id = ?1').bind(id),
      db.prepare('DELETE FROM parties WHERE id = ?1').bind(id),
      db.prepare("INSERT OR REPLACE INTO tombstones (coll, id, party_id, deleted_at) VALUES ('parties', ?1, ?1, ?2)").bind(id, now),
    ]);
  } else fail(405, 'not_allowed', 'Players can’t be deleted.');
  return { ok: true };
}

/** Brings in an export from the original app: new parties led by the importer, players unlinked. */
export async function importExport(db, uid, exp) {
  if (!exp || exp.app !== 'judgement-scorebook' || typeof exp.parties !== 'object' || typeof exp.players !== 'object' || typeof exp.games !== 'object') {
    fail(400, 'bad_export', 'That isn’t an export from the Judgement scorebook.');
  }
  const parties = Object.entries(exp.parties || {}), players = Object.entries(exp.players || {}), games = Object.entries(exp.games || {});
  const ids = [...parties, ...players, ...games].map(([id]) => id);
  if (!ids.every(id => ID_RE.test(id))) fail(400, 'bad_export', 'The export has an id the app can’t use.');
  for (const [coll, list] of [['parties', parties], ['players', players], ['games', games]]) {
    for (let i = 0; i < list.length; i += 50) {
      const chunk = list.slice(i, i + 50).map(([id]) => id);
      const hit = await db.prepare(`SELECT id FROM ${coll} WHERE id IN (${placeholders(chunk.length, 1)}) LIMIT 1`).bind(...chunk).first();
      if (hit) fail(409, 'already_imported', 'This export has already been imported.');
    }
  }
  const now = Date.now(), stmts = [];
  for (const [id, raw] of players) {
    const d = clean(raw); d.claimedBy = null;
    if (typeof d.name !== 'string' || !d.name.trim()) d.name = 'Player';
    stmts.push(db.prepare('INSERT INTO players (id, name, color, photo, user_id, created_by, created_at, data, updated_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?8)')
      .bind(id, d.name.trim(), Number.isInteger(d.color) ? d.color : 0, '', uid, d.createdAt || now, JSON.stringify(d), now));
  }
  for (const [id, raw] of parties) {
    const d = clean(raw); d.leaderUser = null;
    if (typeof d.name !== 'string' || !d.name.trim()) d.name = 'Party';
    stmts.push(db.prepare('INSERT INTO parties (id, name, leader_player, created_by, created_at, data, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
      .bind(id, d.name.trim(), d.leaderId || null, uid, d.createdAt || now, JSON.stringify(d), now));
    stmts.push(db.prepare("INSERT INTO members (party_id, user_id, role, joined_at) VALUES (?1, ?2, 'leader', ?3)").bind(id, uid, now));
    for (const pid of new Set(Array.isArray(d.memberIds) ? d.memberIds : [])) {
      if (exp.players[pid]) stmts.push(db.prepare('INSERT OR IGNORE INTO party_players (party_id, player_id) VALUES (?1, ?2)').bind(id, pid));
    }
  }
  let skipped = 0;
  for (const [id, raw] of games) {
    const d = clean(raw);
    if (!exp.parties[d.partyId] || !['live', 'done', 'deleted'].includes(d.status)) { skipped++; continue; }
    if (d.kind === 'online' && d.status === 'live') { skipped++; continue; } // an unfinished online table can't move servers
    const kind = ['tracked', 'manual', 'online'].includes(d.kind) ? d.kind : 'tracked';
    stmts.push(db.prepare('INSERT INTO games (id, party_id, kind, status, data, started_at, ended_at, deleted_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
      .bind(id, d.partyId, kind, d.status, JSON.stringify(d), d.startedAt || null, d.endedAt || null, d.deletedAt || null, now));
  }
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
  return { ok: true, parties: parties.length, players: players.length, games: games.length - skipped, skipped };
}

/* ---------- invites and members ---------- */
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (0/o, 1/l/i)
function newCode() {
  const r = new Uint8Array(10); crypto.getRandomValues(r);
  return Array.from(r, x => CODE_CHARS[x % CODE_CHARS.length]).join('');
}
async function partyFor(db, uid, partyId) {
  if (!(await isMember(db, uid, partyId))) fail(403, 'forbidden');
  const p = await getDoc(db, 'parties', partyId);
  if (!p) fail(404, 'not_found');
  return p.data;
}
const touchParty = (db, partyId, now) => db.prepare('UPDATE parties SET updated_at = ?2 WHERE id = ?1').bind(partyId, now);

/** The party's join link, made if there isn't one yet (or replaced when `fresh`). Leader only, once there is a leader. */
export async function getInvite(db, uid, partyId, fresh = false) {
  const party = await partyFor(db, uid, partyId);
  if (!canManage(party, uid)) fail(403, 'leader_only', 'Only the party leader can invite people.');
  const now = Date.now();
  if (!fresh) {
    const cur = await db.prepare('SELECT code FROM invites WHERE party_id = ?1 AND active = 1 ORDER BY created_at DESC LIMIT 1').bind(partyId).first();
    if (cur) return { code: cur.code };
  }
  const code = newCode();
  await db.batch([
    db.prepare('UPDATE invites SET active = 0 WHERE party_id = ?1').bind(partyId),
    db.prepare('INSERT INTO invites (code, party_id, created_by, created_at, active) VALUES (?1, ?2, ?3, ?4, 1)').bind(code, partyId, uid, now),
    touchParty(db, partyId, now),
  ]);
  return { code };
}

export async function stopInvites(db, uid, partyId) {
  const party = await partyFor(db, uid, partyId);
  if (!canManage(party, uid)) fail(403, 'leader_only', 'Only the party leader can turn off the link.');
  const now = Date.now();
  await db.batch([db.prepare('UPDATE invites SET active = 0 WHERE party_id = ?1').bind(partyId), touchParty(db, partyId, now)]);
  return { ok: true };
}

/** What someone opening a join link sees before joining. */
export async function inviteInfo(db, uid, code) {
  const inv = await db.prepare(
    `SELECT i.party_id, p.name, u.name AS by_name, (SELECT COUNT(*) FROM members m WHERE m.party_id = i.party_id) AS n,
            EXISTS (SELECT 1 FROM members m WHERE m.party_id = i.party_id AND m.user_id = ?2) AS already
     FROM invites i JOIN parties p ON p.id = i.party_id LEFT JOIN users u ON u.id = i.created_by
     WHERE i.code = ?1 AND i.active = 1`
  ).bind(String(code || ''), uid).first();
  if (!inv) fail(404, 'invite_gone', 'This invite link doesn’t work any more. Ask for a new one.');
  return { partyId: inv.party_id, name: inv.name, invitedBy: inv.by_name || '', members: inv.n, already: !!inv.already };
}

export async function joinInvite(db, uid, code) {
  const info = await inviteInfo(db, uid, code);
  if (!info.already) {
    const now = Date.now();
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO members (party_id, user_id, role, joined_at) VALUES (?1, ?2, 'member', ?3)").bind(info.partyId, uid, now),
      touchParty(db, info.partyId, now),
    ]);
  }
  return { ok: true, partyId: info.partyId };
}

/** Removes a member: yourself (leaving) or, for the leader, anyone else. */
export async function removeMember(db, uid, partyId, who) {
  const party = await partyFor(db, uid, partyId);
  if (who !== uid && !canManage(party, uid)) fail(403, 'leader_only', 'Only the party leader can remove people.');
  if (party.leaderUser && party.leaderUser === who) fail(409, 'leader_leaving', 'Hand leadership to someone else first.');
  const now = Date.now();
  const stmts = [db.prepare('DELETE FROM members WHERE party_id = ?1 AND user_id = ?2').bind(partyId, who), touchParty(db, partyId, now)];
  // Someone who is removed is no longer "This is me" on the party's players they had linked? They keep
  // their player link: it is theirs across parties, and their past scores stay with the player.
  await db.batch(stmts);
  return { ok: true };
}

/** Invite codes for the parties this user manages, shown on the party page. */
export async function myInvites(db, uid, partyIds) {
  if (!partyIds.length) return {};
  const { results } = await db.prepare(
    `SELECT i.party_id, i.code, p.data FROM invites i JOIN parties p ON p.id = i.party_id
     WHERE i.active = 1 AND i.party_id IN (${placeholders(partyIds.length, 1)}) ORDER BY i.created_at`
  ).bind(...partyIds).all();
  const out = {};
  for (const r of results) if (canManage(parse(r.data), uid)) out[r.party_id] = r.code;
  return out;
}
