import { userFromRequest } from './auth.js';
import { ensureSchema } from './schema.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const configured = env => !!env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== 'REPLACE_ME';

/* Records (or refreshes) a signed-in user in the scorebook, once the database exists. */
async function saveUser(env, user) {
  if (!env.DB) return false;
  await ensureSchema(env.DB);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO users (id, name, email, photo, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email, last_seen = excluded.last_seen,
       name = CASE WHEN users.name = '' THEN excluded.name ELSE users.name END,
       photo = CASE WHEN users.photo = '' THEN excluded.photo ELSE users.photo END`
  ).bind(user.uid, user.name, user.email, user.photo, now).run();
  return true;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      let database = false;
      if (env.DB) {
        try { database = { schema: await ensureSchema(env.DB) }; }
        catch (e) { console.error('schema check failed', e); database = { error: 'unavailable' }; }
      }
      return json({ ok: true, app: 'kachufula', signIn: configured(env), database });
    }

    if (url.pathname === '/api/me') {
      if (!configured(env)) return json({ error: 'not_configured' }, 503);
      const user = await userFromRequest(request, env);
      if (!user) return json({ error: 'signed_out' }, 401);
      let database = false;
      try { database = await saveUser(env, user); } catch (e) { console.error('saveUser failed', e); }
      return json({ user, database });
    }

    if (url.pathname.startsWith('/api/')) return json({ error: 'not_found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
