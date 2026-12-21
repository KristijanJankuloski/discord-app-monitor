import type { Db } from './database.ts';
import type { SentryMonitorConfig } from '../config/types.ts';

// Upserts config monitors by name. Monitors missing from the config are left in place
// so their announced history survives if they are added back later.
export function syncMonitors(db: Db, monitors: SentryMonitorConfig[]): Map<string, number> {
  const ids = new Map<string, number>();
  const insertCredential = db.prepare('INSERT OR IGNORE INTO credentials (name) VALUES (?)');
  const insertMonitor = db.prepare('INSERT OR IGNORE INTO sentry_monitors (name) VALUES (?)');
  const selectMonitor = db.prepare('SELECT id FROM sentry_monitors WHERE name = ?');
  for (const m of monitors) {
    insertCredential.run(m.credential);
    insertMonitor.run(m.name);
    const row = selectMonitor.get(m.name) as { id: number };
    ids.set(m.name, row.id);
  }
  return ids;
}
