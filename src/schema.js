import m0001 from '../migrations/0001_init.sql';

/* Migrations in order. Each one's statements are written so they are safe to run twice
   (IF NOT EXISTS), because two servers may start at the same moment. */
export const MIGRATIONS = [{ version: 1, sql: m0001 }];

/** Splits a migration file into single statements, dropping -- comments. */
export function statements(sql) {
  return sql
    .split('\n')
    .map(line => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map(s => s.trim())
    .filter(Boolean);
}

let ready = null;

/** Brings the database up to the latest version once per server instance; returns that version. */
export function ensureSchema(db, migrations = MIGRATIONS) {
  if (!ready) ready = migrate(db, migrations).catch(e => { ready = null; throw e; });
  return ready;
}

export async function migrate(db, migrations = MIGRATIONS) {
  await db.prepare('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)').run();
  const row = await db.prepare('SELECT MAX(version) AS v FROM schema_version').first();
  let current = (row && row.v) || 0;
  for (const m of migrations) {
    if (m.version <= current) continue;
    const batch = statements(m.sql).map(s => db.prepare(s));
    batch.push(db.prepare('INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (?1, ?2)').bind(m.version, Date.now()));
    await db.batch(batch);
    current = m.version;
  }
  return current;
}

/** Test hook: forget that the schema was checked. */
export function resetSchemaCheck() { ready = null; }
