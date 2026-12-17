// SQLite storage (Node's built-in node:sqlite, no native build needed).
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(process.env.DB_FILE || path.join(DATA_DIR, 'vyron.db'));

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (
  discord_id   TEXT PRIMARY KEY,
  username     TEXT,
  avatar       TEXT,
  created_at   INTEGER NOT NULL,
  last_seen    INTEGER,
  banned       INTEGER NOT NULL DEFAULT 0,
  ban_reason   TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token        TEXT PRIMARY KEY,
  discord_id   TEXT NOT NULL,
  hwid         TEXT,
  app_version  TEXT,
  created_at   INTEGER NOT NULL,
  last_seen    INTEGER
);
CREATE TABLE IF NOT EXISTS pending_logins (
  state        TEXT PRIMARY KEY,
  hwid         TEXT,
  created_at   INTEGER NOT NULL,
  token        TEXT,
  discord_id   TEXT,
  error        TEXT
);
CREATE TABLE IF NOT EXISTS licences (
  key          TEXT PRIMARY KEY,
  plan         TEXT NOT NULL DEFAULT 'Premium',
  duration_days INTEGER,            -- NULL = lifetime
  note         TEXT,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  redeemed_by  TEXT,
  redeemed_at  INTEGER,
  expires_at   INTEGER,             -- NULL = lifetime (once redeemed)
  hwid         TEXT,
  revoked      INTEGER NOT NULL DEFAULT 0,
  revoked_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_lic_user ON licences(redeemed_by);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
`);

const now = () => Date.now();
const q = (sql) => db.prepare(sql);

function audit(actor, action, target, detail) {
  q('INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').run(now(), actor || null, action, target || null, detail ? String(detail) : null);
}

module.exports = { db, q, now, audit, DATA_DIR };
