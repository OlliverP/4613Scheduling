// One database layer for both places the site runs: a local file, or Turso when it is hosted.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('captain','mentor','leader','member')), subteam TEXT)`,
  'CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS links (
    id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('invite','reset','setup')),
    role TEXT, email TEXT, reusable INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
    user_id INTEGER, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, email TEXT NOT NULL, availability TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS memberships (
    person_id INTEGER NOT NULL, subteam TEXT NOT NULL, is_leader INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (person_id, subteam))`,
  `CREATE TABLE IF NOT EXISTS weeks (
    subteam TEXT NOT NULL, week TEXT NOT NULL, criteria TEXT NOT NULL, draft TEXT, published TEXT, PRIMARY KEY (subteam, week))`,
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
];

export async function openDb({ url, authToken }) {
  // The hosted site talks to Turso over HTTPS and never loads the local SQLite engine.
  const { createClient } = url.startsWith('file:') ? await import('@libsql/client/sqlite3') : await import('@libsql/client/http');
  const client = createClient({ url, authToken });
  await client.batch(SCHEMA, 'write');
  const all = async (sql, ...args) => (await client.execute({ sql, args })).rows.map((r) => ({ ...r }));
  return {
    all,
    get: async (sql, ...args) => (await all(sql, ...args))[0],
    /** Run [sql, ...args] statements together: either all of them are saved or none are. */
    batch: async (statements) => (await client.batch(statements.map(([sql, ...args]) => ({ sql, args })), 'write')).map((r) => r.rows.map((x) => ({ ...x }))),
    close: () => client.close(),
  };
}
