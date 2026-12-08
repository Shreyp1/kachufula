import { userFromRequest } from './auth.js';
import { ensureSchema } from './schema.js';
import { HttpError, readData, writeDoc, deleteDoc, importExport, getInvite, stopInvites, inviteInfo, joinInvite, removeMember } from './api.js';
export { TableServer } from './table-do.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const configured = env => !!env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== 'REPLACE_ME';
const MAX_BODY = 8_000_000; // an import of a large scorebook with photos stays well under this

/* Records (or refreshes) a signed-in user in the scorebook. Done once per user per server instance. */
const seen = new Set();
async function saveUser(env, user, force = false) {
  if (!env.DB) return false;
  await ensureSchema(env.DB);
  if (seen.has(user.uid) && !force) return true;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO users (id, name, email, photo, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email, last_seen = excluded.last_seen,
       name = CASE WHEN users.name = '' THEN excluded.name ELSE users.name END,
       photo = CASE WHEN users.photo = '' THEN excluded.photo ELSE users.photo END`
  ).bind(user.uid, user.name, user.email, user.photo, now).run();
  seen.add(user.uid);
  return true;
}

async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'That is too big to send.');
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'too_large', 'That is too big to send.');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'bad_json', 'The request wasn’t valid.'); }
}

async function api(request, env, url) {
  const path = url.pathname;

  if (path === '/api/health') {
    let database = false;
    if (env.DB) {
      try { database = { schema: await ensureSchema(env.DB) }; }
      catch (e) { console.error('schema check failed', e); database = { error: 'unavailable' }; }
    }
    return json({ ok: true, app: 'kachufula', signIn: configured(env), database });
  }

  if (!configured(env) && env.DEV_AUTH !== '1') return json({ error: 'not_configured' }, 503);
  const user = await userFromRequest(request, env);
  if (!user) return json({ error: 'signed_out' }, 401);

  if (path === '/api/me') {
    let database = false;
    try { database = await saveUser(env, user, true); } catch (e) { console.error('saveUser failed', e); }
    return json({ user, database });
  }

  if (!env.DB) return json({ error: 'no_database' }, 503);
  await saveUser(env, user);
  const db = env.DB, method = request.method;

  if (path === '/api/data' && method === 'GET') {
    const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
    return json({ uid: user.uid, ...(await readData(db, user.uid, since)) });
  }
  if (path === '/api/import' && method === 'POST') {
    return json(await importExport(db, user.uid, await readJson(request)));
  }
  let r;
  if ((r = path.match(/^\/api\/parties\/([^/]+)\/invite$/))) {
    const pid = decodeURIComponent(r[1]);
    if (method === 'POST') { const body = await readJson(request).catch(() => ({})); return json(await getInvite(db, user.uid, pid, !!(body && body.fresh))); }
    if (method === 'DELETE') return json(await stopInvites(db, user.uid, pid));
  }
  if ((r = path.match(/^\/api\/parties\/([^/]+)\/members\/([^/]+)$/)) && method === 'DELETE') {
    return json(await removeMember(db, user.uid, decodeURIComponent(r[1]), decodeURIComponent(r[2])));
  }
  if ((r = path.match(/^\/api\/invite\/([a-z0-9]{6,20})$/))) {
    if (method === 'GET') return json(await inviteInfo(db, user.uid, r[1]));
    if (method === 'POST') return json(await joinInvite(db, user.uid, r[1]));
  }
  const m = path.match(/^\/api\/(parties|players|games)\/([^/]+)$/);
  if (m) {
    const id = decodeURIComponent(m[2]);
    if (method === 'PUT') return json(await writeDoc(db, user.uid, m[1], id, await readJson(request)));
    if (method === 'DELETE') return json(await deleteDoc(db, user.uid, m[1], id));
    return json({ error: 'method_not_allowed' }, 405);
  }
  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // A phone joining an online table: hand the WebSocket to that game's table server, which checks
    // the sign-in itself (browsers can't send headers on a WebSocket, so the token comes in a message).
    const t = url.pathname.match(/^\/api\/tables\/([A-Za-z0-9_-]{1,64})\/ws$/);
    if (t) {
      if (request.headers.get('upgrade') !== 'websocket') return json({ error: 'expected_websocket' }, 426);
      return env.TABLE.get(env.TABLE.idFromName(t[1])).fetch(request);
    }
    try {
      return await api(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
      console.error('api error', e);
      const msg = String(e && e.message || e);
      if (/UNIQUE constraint failed: players\.user_id/.test(msg)) return json({ error: 'already_linked', message: 'You are already linked to another player.' }, 409);
      return json({ error: 'server_error', message: 'Something went wrong. Try again.' }, 500);
    }
  },
};
