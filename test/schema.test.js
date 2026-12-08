import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrate, statements, MIGRATIONS } from '../src/schema.js';
import { fakeD1 } from './fake-d1.js';

test('splits a migration into statements without comments', () => {
  const s = statements(MIGRATIONS[0].sql);
  assert.ok(s.length >= 10);
  assert.ok(s.every(x => !x.includes('--')));
});

test('creates every table and records the version', async () => {
  const db = fakeD1();
  assert.equal(await migrate(db), 2);
  const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(r => r.name);
  for (const t of ['users', 'parties', 'members', 'invites', 'players', 'party_players', 'games', 'tombstones', 'schema_version']) assert.ok(tables.includes(t), t);
});

test('running it again changes nothing', async () => {
  const db = fakeD1();
  await migrate(db);
  db.raw.prepare("INSERT INTO users VALUES ('u1', 'Asha', '', '', 1, 1)").run();
  assert.equal(await migrate(db), 2);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
});
