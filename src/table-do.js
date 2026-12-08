/* One Durable Object per online game: it holds the table's state, talks to every phone over a
   WebSocket, and writes the game into the scorebook as rounds finish.

   It uses the WebSocket hibernation API: while nobody is acting, the object can be evicted from
   memory without dropping the phones' connections, so an idle table costs no compute. Nothing is
   kept only in memory: state lives in this object's storage and each socket's attachment.

   Messages from a phone (JSON):  hello {token} · sit {pid} · leave · start · bid {v} · play {c}
                                  · end · cancel · reveal
   Messages to a phone:           state {state, you} · error {code, message} · gone {reason} */
import { DurableObject } from 'cloudflare:workers';
import { userFromToken } from './auth.js';
import { ensureSchema } from './schema.js';
import { newTable, act, dealNext, publicState, privateState, gameRecordPatch, derive, Refused } from './table.js';

const HELLO_TIMEOUT_MS = 10_000;

export class TableServer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.st = undefined;
    // Phones send "ping" every 30 s to keep mobile networks from dropping the socket; answering it
    // without waking the object keeps idle tables free.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async state() {
    if (this.st === undefined) this.st = (await this.ctx.storage.get('st')) || null;
    return this.st;
  }
  async persist() { await this.ctx.storage.put('st', this.st); }

  /* Creates the table from the scorebook's game record the first time anyone connects. */
  async loadOrCreate(gid) {
    const st = await this.state();
    if (st) return st;
    await ensureSchema(this.env.DB);
    const row = await this.env.DB.prepare('SELECT party_id, kind, status, data FROM games WHERE id = ?1').bind(gid).first();
    if (!row || row.kind !== 'online' || row.status !== 'live') return null;
    this.st = newTable(gid, row.party_id, JSON.parse(row.data));
    await this.persist();
    return this.st;
  }

  async fetch(request) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const gid = new URL(request.url).pathname.split('/')[3];
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ gid, uid: null, at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  /* Open sockets only; `gone` is one that is closing right now and must not count as online. */
  sockets(gone = null) {
    return this.ctx.getWebSockets().filter(ws => ws !== gone && ws.readyState === 1).map(ws => ({ ws, a: ws.deserializeAttachment() || {} }));
  }
  online(gone = null) { return new Set(this.sockets(gone).map(s => s.a.uid).filter(Boolean)); }

  broadcast(gone = null) {
    if (!this.st) return;
    const pub = publicState(this.st, this.online(gone));
    for (const { ws, a } of this.sockets(gone)) {
      if (!a.uid) continue;
      try { ws.send(JSON.stringify({ type: 'state', state: pub, you: privateState(this.st, a.uid) })); } catch {}
    }
  }
  send(ws, msg) { try { ws.send(JSON.stringify(msg)); } catch {} }

  async webSocketMessage(ws, raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const a = ws.deserializeAttachment() || {};

    if (msg.type === 'hello') {
      const user = await userFromToken(msg.token, this.env);
      if (!user) { this.send(ws, { type: 'error', code: 'signed_out', message: 'Sign in again.' }); ws.close(4001, 'signed out'); return; }
      await ensureSchema(this.env.DB);
      const ok = await this.env.DB.prepare('SELECT 1 AS ok FROM games g JOIN members m ON m.party_id = g.party_id WHERE g.id = ?1 AND m.user_id = ?2')
        .bind(a.gid, user.uid).first();
      if (!ok) { this.send(ws, { type: 'gone', reason: 'forbidden' }); ws.close(4003, 'not a member'); return; }
      const st = await this.loadOrCreate(a.gid);
      if (!st) { this.send(ws, { type: 'gone', reason: 'missing' }); ws.close(4004, 'no table'); return; }
      ws.serializeAttachment({ ...a, uid: user.uid, name: user.name });
      this.broadcast(); // everyone sees this person come online; this socket gets its first state
      return;
    }
    if (!a.uid) {
      if (Date.now() - (a.at || 0) > HELLO_TIMEOUT_MS) ws.close(4001, 'no hello');
      return;
    }

    const st = await this.state();
    if (!st) return;
    try {
      const ctx = { dealDelay: Number(this.env.DEAL_DELAY_MS) || undefined };
      if (msg.type === 'sit' && typeof msg.pid === 'string') {
        const p = await this.env.DB.prepare('SELECT user_id FROM players WHERE id = ?1').bind(msg.pid).first();
        ctx.claimedBy = p ? p.user_id : null;
      }
      if (msg.type === 'end' || msg.type === 'cancel' || msg.type === 'reveal') {
        const p = await this.env.DB.prepare('SELECT data FROM parties WHERE id = ?1').bind(st.partyId).first();
        ctx.leaderUser = p ? (JSON.parse(p.data).leaderUser || null) : null;
      }
      const fx = act(st, a.uid, msg, ctx);
      await this.persist();
      if (fx.alarm) await this.ctx.storage.setAlarm(fx.alarm);
      this.broadcast();
      if (fx.save || msg.type === 'start') await this.save();
      if (st.status === 'cancelled' || st.status === 'ended') await this.ctx.storage.deleteAlarm();
    } catch (e) {
      if (e instanceof Refused) this.send(ws, { type: 'error', code: e.code, message: e.message });
      else { console.error('table error', e); this.send(ws, { type: 'error', code: 'server_error', message: 'Something went wrong. Try again.' }); }
    }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch {}
    await this.state();
    this.broadcast(ws);
  }
  async webSocketError(ws) { await this.state(); this.broadcast(ws); }

  /* The next round's cards, a few seconds after the last hand, so every phone can show the round's end. */
  async alarm() {
    const st = await this.state();
    if (!st) return;
    if (dealNext(st)) { await this.persist(); this.broadcast(); }
  }

  /* Writes the game into the scorebook in the original app's format, so leaderboards update. */
  async save() {
    const st = this.st;
    const row = await this.env.DB.prepare('SELECT data FROM games WHERE id = ?1').bind(st.gid).first();
    if (!row) return;
    const data = { ...JSON.parse(row.data), ...gameRecordPatch(st) };
    await this.env.DB.prepare('UPDATE games SET status = ?2, data = ?3, started_at = ?4, ended_at = ?5, deleted_at = ?6, updated_at = ?7 WHERE id = ?1')
      .bind(st.gid, data.status || 'live', JSON.stringify(data), data.startedAt || null, data.endedAt || null, data.deletedAt || null, Date.now()).run();
    st.savedRounds = derive(st).rounds.length;
    await this.persist();
  }
}
