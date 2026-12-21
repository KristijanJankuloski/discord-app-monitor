import type { Db } from './database.ts';

export function isBaselined(db: Db, monitorId: number): boolean {
  const row = db.prepare('SELECT baselined FROM sentry_monitors WHERE id = ?').get(monitorId) as { baselined: number } | undefined;
  return row?.baselined === 1;
}

export function markBaselined(db: Db, monitorId: number): void {
  db.prepare('UPDATE sentry_monitors SET baselined = 1 WHERE id = ?').run(monitorId);
}

export function getAnnounced(db: Db, monitorId: number, issueId: string): { regressionKey: string | null } | undefined {
  const row = db
    .prepare('SELECT regression_key FROM announced_issues WHERE monitor_id = ? AND issue_id = ?')
    .get(monitorId, issueId) as { regression_key: string | null } | undefined;
  return row === undefined ? undefined : { regressionKey: row.regression_key };
}

export function recordAnnounced(db: Db, monitorId: number, issueId: string, regressionKey: string | null): void {
  db.prepare(
    `INSERT INTO announced_issues (monitor_id, issue_id, regression_key, announced_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (monitor_id, issue_id) DO UPDATE SET regression_key = excluded.regression_key`,
  ).run(monitorId, issueId, regressionKey, Date.now());
}
