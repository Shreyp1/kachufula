// Creates a party with N linked test players on the local server; prints {party, pids, users} as JSON.
import { execSync } from 'node:child_process';
const BASE = 'http://127.0.0.1:8787', N = Number(process.argv[2] || 4), tag = process.argv[3] || Date.now().toString(36);
const names = ['asha', 'bhavya', 'chirag', 'dev', 'esha', 'farhan', 'gauri', 'harsh', 'isha', 'jay'].slice(0, N).map(n => n + tag);
const api = async (u, path, opts = {}) => {
  const r = await fetch(BASE + path, { ...opts, headers: { authorization: `Bearer dev:${u}:${u}`, 'content-type': 'application/json' } });
  const b = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(b)); return b;
};
for (const u of names) await api(u, '/api/data');
const pids = names.map(u => 'pl' + u), party = 'party' + tag;
for (let i = 0; i < N; i++) await api(names[0], '/api/players/' + pids[i], { method: 'PUT', body: JSON.stringify({ name: names[i].replace(tag, '').replace(/^./, c => c.toUpperCase()), color: i, createdAt: Date.now() }) });
await api(names[0], '/api/parties/' + party, { method: 'PUT', body: JSON.stringify({ name: 'Game Night', memberIds: pids, createdAt: Date.now() }) });
execSync(`npx wrangler d1 execute kachufula --local --command "INSERT INTO members (party_id, user_id, role, joined_at) VALUES ${names.slice(1).map(u => `('${party}', 'dev-${u}', 'member', 1)`).join(',')}"`, { stdio: 'pipe' });
for (let i = 0; i < N; i++) {
  const p = (await api(names[i], '/api/data')).players[pids[i]];
  await api(names[i], '/api/players/' + pids[i], { method: 'PUT', body: JSON.stringify({ ...p, claimedBy: 'dev-' + names[i] }) });
}
console.log(JSON.stringify({ party, pids, users: names }));
