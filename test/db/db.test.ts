import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/db/database.ts';
import type { Db } from '../../src/db/database.ts';
import { syncMonitors } from '../../src/db/monitors.ts';
import { getAnnounced, isBaselined, markBaselined, recordAnnounced } from '../../src/db/announced.ts';
import {
  addEndpoint, countEndpoints, dueEndpoints, getEndpoint, listEndpoints, removeEndpoint, saveCertState, saveState, setPaused,
} from '../../src/db/uptime-repo.ts';
import type { EndpointState } from '../../src/db/uptime-repo.ts';
import type { SentryMonitorConfig } from '../../src/config/types.ts';

function monitor(name: string, credential = 'cred'): SentryMonitorConfig {
  return {
    name, baseUrl: 'https://sentry.example.com', organization: 'org', projects: ['p'],
    credential, channelId: '123456789012345678', minLevel: 'error', includeRegressions: true,
  };
}

function tempDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'db-')), 'monitor.db');
}

function endpoint(name: string, interval = 60) {
  return { name, url: `https://${name}.example.com`, channelId: '123456789012345678', intervalSeconds: interval, timeoutSeconds: 10 };
}

test('migrations are idempotent when opened twice', () => {
  const p: string = tempDbPath();
  openDatabase(p).close();
  const db: Db = openDatabase(p);
  assert.equal(countEndpoints(db), 0);
});

test('syncMonitors keeps ids stable across calls', () => {
  const db: Db = openDatabase(':memory:');
  const first: Map<string, number> = syncMonitors(db, [monitor('a'), monitor('b')]);
  const second: Map<string, number> = syncMonitors(db, [monitor('b'), monitor('a'), monitor('c')]);
  assert.equal(second.get('a'), first.get('a'));
  assert.equal(second.get('b'), first.get('b'));
  assert.ok(second.has('c'));
});

test('syncMonitors records credential names only', () => {
  const db: Db = openDatabase(':memory:');
  syncMonitors(db, [monitor('a', 'maincred')]);
  const rows = db.prepare('SELECT name FROM credentials').all() as Array<{ name: string }>;
  assert.deepEqual(rows.map((r) => r.name), ['maincred']);
});

test('baselined survives reopen and is per monitor', () => {
  const p: string = tempDbPath();
  let db: Db = openDatabase(p);
  const ids: Map<string, number> = syncMonitors(db, [monitor('a'), monitor('b')]);
  assert.equal(isBaselined(db, ids.get('a')!), false);
  markBaselined(db, ids.get('a')!);
  db.close();
  db = openDatabase(p);
  const again: Map<string, number> = syncMonitors(db, [monitor('a'), monitor('b')]);
  assert.equal(isBaselined(db, again.get('a')!), true);
  assert.equal(isBaselined(db, again.get('b')!), false);
});

test('getAnnounced returns undefined then the key after recordAnnounced', () => {
  const db: Db = openDatabase(':memory:');
  const id: number = syncMonitors(db, [monitor('a')]).get('a')!;
  assert.equal(getAnnounced(db, id, '42'), undefined);
  recordAnnounced(db, id, '42', null);
  assert.deepEqual(getAnnounced(db, id, '42'), { regressionKey: null });
  recordAnnounced(db, id, '42', 'r1');
  assert.deepEqual(getAnnounced(db, id, '42'), { regressionKey: 'r1' });
});

test('addEndpoint rejects duplicate names ignoring case', () => {
  const db: Db = openDatabase(':memory:');
  addEndpoint(db, endpoint('Site'));
  assert.throws(() => addEndpoint(db, endpoint('site')));
});

test('getEndpoint finds a name ignoring case', () => {
  const db: Db = openDatabase(':memory:');
  addEndpoint(db, endpoint('Site'));
  assert.equal(getEndpoint(db, 'SITE')?.name, 'Site');
});

test('removeEndpoint deletes state too', () => {
  const db: Db = openDatabase(':memory:');
  addEndpoint(db, endpoint('a'));
  assert.equal(removeEndpoint(db, 'a'), true);
  assert.equal(removeEndpoint(db, 'a'), false);
  const n = db.prepare('SELECT COUNT(*) AS n FROM uptime_state').get() as { n: number };
  assert.equal(n.n, 0);
});

test('dueEndpoints skips paused and not-yet-due', () => {
  const db: Db = openDatabase(':memory:');
  const fresh = addEndpoint(db, endpoint('fresh'));
  const paused = addEndpoint(db, endpoint('paused'));
  const recent = addEndpoint(db, endpoint('recent', 60));
  const stale = addEndpoint(db, endpoint('stale', 60));
  setPaused(db, paused.id, true);
  const base: EndpointState = { status: 'up', consecutiveFailures: 0, lastCheckedAt: null, lastReason: null, downSince: null, downNotified: false };
  saveState(db, recent.id, { ...base, lastCheckedAt: 100_000 });
  saveState(db, stale.id, { ...base, lastCheckedAt: 10_000 });
  const due: string[] = dueEndpoints(db, 120_000).map((d) => d.endpoint.name).sort();
  assert.deepEqual(due, ['fresh', 'stale']);
  assert.ok(fresh.id > 0);
});

test('saveState round-trips downNotified and listEndpoints returns it', () => {
  const db: Db = openDatabase(':memory:');
  const e = addEndpoint(db, endpoint('a'));
  const s: EndpointState = { status: 'down', consecutiveFailures: 3, lastCheckedAt: 5, lastReason: 'HTTP 503', downSince: 4, downNotified: true };
  saveState(db, e.id, s);
  assert.deepEqual(listEndpoints(db)[0]!.state, s);
});

test('resume resets a paused endpoint to up with no failures', () => {
  const db: Db = openDatabase(':memory:');
  const e = addEndpoint(db, endpoint('a'));
  setPaused(db, e.id, true);
  assert.equal(listEndpoints(db)[0]!.state.status, 'paused');
  assert.equal(listEndpoints(db)[0]!.endpoint.paused, true);
  setPaused(db, e.id, false);
  const st: EndpointState = listEndpoints(db)[0]!.state;
  assert.equal(st.status, 'up');
  assert.equal(st.consecutiveFailures, 0);
  assert.equal(st.downNotified, false);
});

const DOWN: EndpointState = { status: 'down', consecutiveFailures: 3, lastCheckedAt: 5, lastReason: 'HTTP 503', downSince: 4, downNotified: true };

test('certificate dates start empty and round-trip', () => {
  const db: Db = openDatabase(':memory:');
  const e = addEndpoint(db, endpoint('a'));
  assert.deepEqual(listEndpoints(db)[0]!.cert, { expiresAt: null, warnedFor: null });
  saveCertState(db, e.id, { expiresAt: 5, warnedFor: 4 });
  assert.deepEqual(listEndpoints(db)[0]!.cert, { expiresAt: 5, warnedFor: 4 });
  assert.deepEqual(dueEndpoints(db, 0)[0]!.cert, { expiresAt: 5, warnedFor: 4 });
});

test('saveState, pause and resume keep the certificate dates', () => {
  const db: Db = openDatabase(':memory:');
  const e = addEndpoint(db, endpoint('a'));
  saveCertState(db, e.id, { expiresAt: 5, warnedFor: 4 });
  const steps: Array<() => void> = [() => saveState(db, e.id, DOWN), () => setPaused(db, e.id, true), () => setPaused(db, e.id, false)];
  for (const step of steps) {
    step();
    assert.deepEqual(listEndpoints(db)[0]!.cert, { expiresAt: 5, warnedFor: 4 });
  }
});

test('a version 1 database gains the certificate columns and keeps its endpoints', () => {
  const p: string = tempDbPath();
  const old: Db = openDatabase(p);
  saveState(old, addEndpoint(old, endpoint('a')).id, DOWN);
  old.exec(`
    ALTER TABLE uptime_state DROP COLUMN cert_expires_at;
    ALTER TABLE uptime_state DROP COLUMN cert_warned_for;
    PRAGMA user_version = 1;
  `);
  old.close();
  const db: Db = openDatabase(p);
  const [row] = listEndpoints(db);
  assert.equal(row!.endpoint.name, 'a');
  assert.deepEqual(row!.state, DOWN);
  assert.deepEqual(row!.cert, { expiresAt: null, warnedFor: null });
  db.close();
});
