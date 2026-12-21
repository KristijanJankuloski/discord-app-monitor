import type { Db } from './database.ts';

export interface EndpointRow {
  id: number;
  name: string;
  url: string;
  channelId: string;
  intervalSeconds: number;
  timeoutSeconds: number;
  paused: boolean;
}

export interface EndpointState {
  status: 'up' | 'down' | 'paused';
  consecutiveFailures: number;
  lastCheckedAt: number | null;
  lastReason: string | null;
  downSince: number | null;
  downNotified: boolean;
}

interface JoinedRow {
  id: number; name: string; url: string; channel_id: string; interval_seconds: number; timeout_seconds: number; paused: number;
  status: 'up' | 'down' | 'paused'; consecutive_failures: number; last_checked_at: number | null;
  last_reason: string | null; down_since: number | null; down_notified: number;
}

const JOINED_SELECT = `
  SELECT e.id, e.name, e.url, e.channel_id, e.interval_seconds, e.timeout_seconds, e.paused,
         s.status, s.consecutive_failures, s.last_checked_at, s.last_reason, s.down_since, s.down_notified
  FROM uptime_endpoints e JOIN uptime_state s ON s.endpoint_id = e.id`;

function toEndpoint(r: JoinedRow): EndpointRow {
  return {
    id: r.id, name: r.name, url: r.url, channelId: r.channel_id,
    intervalSeconds: r.interval_seconds, timeoutSeconds: r.timeout_seconds, paused: r.paused === 1,
  };
}

function toState(r: JoinedRow): EndpointState {
  return {
    status: r.status, consecutiveFailures: r.consecutive_failures, lastCheckedAt: r.last_checked_at,
    lastReason: r.last_reason, downSince: r.down_since, downNotified: r.down_notified === 1,
  };
}

export function addEndpoint(db: Db, e: Omit<EndpointRow, 'id' | 'paused'>): EndpointRow {
  db.exec('BEGIN');
  try {
    const res = db
      .prepare('INSERT INTO uptime_endpoints (name, url, channel_id, interval_seconds, timeout_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(e.name, e.url, e.channelId, e.intervalSeconds, e.timeoutSeconds, Date.now());
    const id = Number(res.lastInsertRowid);
    db.prepare('INSERT INTO uptime_state (endpoint_id) VALUES (?)').run(id);
    db.exec('COMMIT');
    return { ...e, id, paused: false };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function removeEndpoint(db: Db, name: string): boolean {
  return Number(db.prepare('DELETE FROM uptime_endpoints WHERE name = ?').run(name).changes) > 0;
}

export function getEndpoint(db: Db, name: string): EndpointRow | undefined {
  const row = db.prepare(`${JOINED_SELECT} WHERE e.name = ?`).get(name) as JoinedRow | undefined;
  return row === undefined ? undefined : toEndpoint(row);
}

export function countEndpoints(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM uptime_endpoints').get() as { n: number }).n;
}

export function listEndpoints(db: Db): Array<{ endpoint: EndpointRow; state: EndpointState }> {
  const rows = db.prepare(`${JOINED_SELECT} ORDER BY e.name`).all() as unknown as JoinedRow[];
  return rows.map((r: JoinedRow) => ({ endpoint: toEndpoint(r), state: toState(r) }));
}

export function setPaused(db: Db, endpointId: number, paused: boolean): void {
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE uptime_endpoints SET paused = ? WHERE id = ?').run(paused ? 1 : 0, endpointId);
    if (paused) {
      db.prepare("UPDATE uptime_state SET status = 'paused' WHERE endpoint_id = ?").run(endpointId);
    } else {
      db.prepare(
        "UPDATE uptime_state SET status = 'up', consecutive_failures = 0, down_since = NULL, down_notified = 0 WHERE endpoint_id = ?",
      ).run(endpointId);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function saveState(db: Db, endpointId: number, s: EndpointState): void {
  db.prepare(
    `UPDATE uptime_state SET status = ?, consecutive_failures = ?, last_checked_at = ?, last_reason = ?,
       down_since = ?, down_notified = ? WHERE endpoint_id = ?`,
  ).run(s.status, s.consecutiveFailures, s.lastCheckedAt, s.lastReason, s.downSince, s.downNotified ? 1 : 0, endpointId);
}

export function dueEndpoints(db: Db, nowMs: number): Array<{ endpoint: EndpointRow; state: EndpointState }> {
  const rows = db
    .prepare(`${JOINED_SELECT} WHERE e.paused = 0 AND (s.last_checked_at IS NULL OR ? - s.last_checked_at >= e.interval_seconds * 1000)`)
    .all(nowMs) as unknown as JoinedRow[];
  return rows.map((r: JoinedRow) => ({ endpoint: toEndpoint(r), state: toState(r) }));
}
