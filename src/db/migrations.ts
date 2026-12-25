import type { DatabaseSync } from 'node:sqlite';

// Each entry runs once, in order. PRAGMA user_version records how many have run.
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE credentials (name TEXT PRIMARY KEY);
  CREATE TABLE sentry_monitors (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    baselined INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE announced_issues (
    monitor_id INTEGER NOT NULL REFERENCES sentry_monitors(id),
    issue_id TEXT NOT NULL,
    regression_key TEXT,
    announced_at INTEGER NOT NULL,
    PRIMARY KEY (monitor_id, issue_id)
  );
  CREATE TABLE uptime_endpoints (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    url TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    interval_seconds INTEGER NOT NULL,
    timeout_seconds INTEGER NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE uptime_state (
    endpoint_id INTEGER PRIMARY KEY REFERENCES uptime_endpoints(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'up',
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_checked_at INTEGER,
    last_reason TEXT,
    down_since INTEGER,
    down_notified INTEGER NOT NULL DEFAULT 0
  );
  `,
  `
  ALTER TABLE uptime_state ADD COLUMN cert_expires_at INTEGER;
  ALTER TABLE uptime_state ADD COLUMN cert_warned_for INTEGER;
  `,
];

export function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v: number = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
