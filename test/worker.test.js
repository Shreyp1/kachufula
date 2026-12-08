import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

const assets = { fetch: async () => new Response('<html>app</html>', { headers: { 'content-type': 'text/html' } }) };
const call = (path, env, init) => worker.fetch(new Request('https://kachufula.example' + path, init), env);

test('health reports what is set up', async () => {
  const res = await call('/api/health', { ASSETS: assets, FIREBASE_PROJECT_ID: 'REPLACE_ME' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, app: 'kachufula', signIn: false, database: false });
});

test('/api/me says sign-in is not set up before the project id is filled in', async () => {
  const res = await call('/api/me', { ASSETS: assets, FIREBASE_PROJECT_ID: 'REPLACE_ME' });
  assert.equal(res.status, 503);
});

test('/api/me without a token is signed out', async () => {
  const res = await call('/api/me', { ASSETS: assets, FIREBASE_PROJECT_ID: 'p' });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'signed_out');
});

test('/api/me with a bad token is refused', async () => {
  const res = await call('/api/me', { ASSETS: assets, FIREBASE_PROJECT_ID: 'p' }, { headers: { authorization: 'Bearer abc' } });
  assert.equal(res.status, 401);
});

test('unknown API paths need sign-in, then are 404; everything else is the app', async () => {
  assert.equal((await call('/api/nope', { ASSETS: assets, FIREBASE_PROJECT_ID: 'p' })).status, 401);
  assert.equal((await call('/api/nope', { ASSETS: assets, DEV_AUTH: '1', DB: (await import('./fake-d1.js')).fakeD1() }, { headers: { authorization: 'Bearer dev:u1' } })).status, 404);
  const page = await call('/party/123', { ASSETS: assets });
  assert.equal(await page.text(), '<html>app</html>');
});

test('health creates the scorebook tables when the database is bound', async () => {
  const { fakeD1 } = await import('./fake-d1.js');
  const { resetSchemaCheck } = await import('../src/schema.js');
  resetSchemaCheck();
  const res = await call('/api/health', { ASSETS: assets, FIREBASE_PROJECT_ID: 'p', DB: fakeD1() });
  assert.deepEqual((await res.json()).database, { schema: 2 });
});
