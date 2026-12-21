import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/db/database.ts';
import type { Db } from '../../src/db/database.ts';
import { syncMonitors } from '../../src/db/monitors.ts';
import { getAnnounced, isBaselined } from '../../src/db/announced.ts';
import { pollMonitor } from '../../src/sentry/poller.ts';
import type { SentryClient, SentryIssue } from '../../src/sentry/client.ts';
import type { Notification, Notifier } from '../../src/notifier.ts';
import type { SentryMonitorConfig } from '../../src/config/types.ts';
import { createLogger } from '../../src/shared/logger.ts';

function issue(id: string, over: Partial<SentryIssue> = {}): SentryIssue {
  return {
    id, title: `Title ${id}`, level: 'error', firstSeen: `2026-01-0${(Number(id) % 9) + 1}T00:00:00Z`, lastSeen: '2026-02-01T00:00:00Z',
    count: 3, permalink: `https://sentry.example.com/issues/${id}/`, projectSlug: 'proj', regressed: false, ...over,
  };
}

const MONITOR: SentryMonitorConfig = {
  name: 'm', baseUrl: 'https://sentry.example.com', organization: 'org', projects: ['proj'], credential: 'c',
  channelId: '123456789012345678', minLevel: 'error', includeRegressions: true,
};

interface Rig {
  db: Db; monitorId: number; sent: Notification[]; logs: string[];
  state: { issues: SentryIssue[]; clientFails: boolean; sendFails: boolean };
  poll(monitor?: SentryMonitorConfig, threshold?: number): Promise<void>;
}

function rig(db: Db = openDatabase(':memory:')): Rig {
  const monitorId: number = syncMonitors(db, [MONITOR]).get('m')!;
  const state = { issues: [] as SentryIssue[], clientFails: false, sendFails: false };
  const sent: Notification[] = [];
  const logs: string[] = [];
  const client: SentryClient = {
    listUnresolvedIssues: async () => {
      if (state.clientFails) throw new Error('sentry down');
      return state.issues;
    },
  };
  const notifier: Notifier = {
    send: async (n: Notification) => {
      if (state.sendFails) throw new Error('discord down');
      sent.push(n);
    },
  };
  return {
    db, monitorId, sent, logs, state,
    poll: (monitor: SentryMonitorConfig = MONITOR, threshold = 5) =>
      pollMonitor({ db, monitor, monitorId, client, notifier, log: createLogger([], (l: string) => logs.push(l)), summaryThreshold: threshold }),
  };
}

test('first poll baselines and posts nothing', async () => {
  const r: Rig = rig();
  r.state.issues = [issue('1'), issue('2')];
  await r.poll();
  assert.equal(r.sent.length, 0);
  assert.equal(isBaselined(r.db, r.monitorId), true);
  assert.notEqual(getAnnounced(r.db, r.monitorId, '1'), undefined);
});

test('second poll posts only the new issue', async () => {
  const r: Rig = rig();
  r.state.issues = [issue('1')];
  await r.poll();
  r.state.issues = [issue('1'), issue('2')];
  await r.poll();
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0]!.kind, 'sentry-issue');
  await r.poll();
  assert.equal(r.sent.length, 1);
});

test('a baselined monitor with zero issues stays baselined after reopen', async () => {
  const r: Rig = rig();
  await r.poll();
  assert.equal(isBaselined(r.db, r.monitorId), true);
  r.state.issues = [issue('9')];
  await r.poll();
  assert.equal(r.sent.length, 1);
});

test('issues below minLevel are skipped', async () => {
  const r: Rig = rig();
  await r.poll();
  r.state.issues = [issue('1', { level: 'warning' }), issue('2', { level: 'fatal' })];
  await r.poll();
  assert.equal(r.sent.length, 1);
  assert.ok(r.sent[0]!.kind === 'sentry-issue' && r.sent[0]!.title === 'Title 2');
});

test('more than summaryThreshold new issues posts one summary', async () => {
  const r: Rig = rig();
  await r.poll();
  r.state.issues = Array.from({ length: 7 }, (_, i) => issue(String(i + 1)));
  await r.poll(MONITOR, 5);
  assert.equal(r.sent.length, 1);
  const n: Notification = r.sent[0]!;
  assert.ok(n.kind === 'sentry-summary' && n.total === 7);
  await r.poll(MONITOR, 5);
  assert.equal(r.sent.length, 1);
});

test('a regressed issue is announced once when includeRegressions is true', async () => {
  const r: Rig = rig();
  r.state.issues = [issue('1')];
  await r.poll();
  r.state.issues = [issue('1', { regressed: true })];
  await r.poll();
  await r.poll();
  assert.equal(r.sent.length, 1);
});

test('a regressed issue is never announced when includeRegressions is false', async () => {
  const r: Rig = rig();
  const off: SentryMonitorConfig = { ...MONITOR, includeRegressions: false };
  r.state.issues = [issue('1')];
  await r.poll(off);
  r.state.issues = [issue('1', { regressed: true }), issue('2', { regressed: true })];
  await r.poll(off);
  assert.equal(r.sent.length, 0);
});

test('notifier failure leaves the issue unrecorded and the next poll retries it', async () => {
  const r: Rig = rig();
  await r.poll();
  r.state.issues = [issue('1')];
  r.state.sendFails = true;
  await r.poll();
  assert.equal(getAnnounced(r.db, r.monitorId, '1'), undefined);
  r.state.sendFails = false;
  await r.poll();
  assert.equal(r.sent.length, 1);
  assert.notEqual(getAnnounced(r.db, r.monitorId, '1'), undefined);
});

test('client failure logs and does not throw or record', async () => {
  const r: Rig = rig();
  r.state.clientFails = true;
  await r.poll();
  assert.equal(isBaselined(r.db, r.monitorId), false);
  assert.ok(r.logs.some((l: string) => l.includes('sentry down')));
});

test('a failed first poll does not baseline, so the retry still baselines silently', async () => {
  const r: Rig = rig();
  r.state.clientFails = true;
  await r.poll();
  r.state.clientFails = false;
  r.state.issues = [issue('1'), issue('2')];
  await r.poll();
  assert.equal(r.sent.length, 0);
});

test('keys on issue id, not title', async () => {
  const r: Rig = rig();
  r.state.issues = [issue('1', { title: 'Same' })];
  await r.poll();
  r.state.issues = [issue('1', { title: 'Same' }), issue('2', { title: 'Same' })];
  await r.poll();
  assert.equal(r.sent.length, 1);
});

test('a message Discord keeps rejecting does not block newer issues', async () => {
  const db: Db = openDatabase(':memory:');
  const monitorId: number = syncMonitors(db, [MONITOR]).get('m')!;
  const sent: Notification[] = [];
  const client: SentryClient = { listUnresolvedIssues: async () => state.issues };
  const state = { issues: [] as SentryIssue[] };
  const notifier: Notifier = {
    send: async (n: Notification) => {
      if (n.kind === 'sentry-issue' && n.title === 'Title 1') throw new Error('400 invalid form body');
      sent.push(n);
    },
  };
  const deps = { db, monitor: MONITOR, monitorId, client, notifier, log: createLogger([], () => {}), summaryThreshold: 5 };
  await pollMonitor(deps);
  state.issues = [issue('1'), issue('2')];
  await pollMonitor(deps);
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.kind === 'sentry-issue' && sent[0]!.title === 'Title 2');
  assert.equal(getAnnounced(db, monitorId, '1'), undefined);
  assert.notEqual(getAnnounced(db, monitorId, '2'), undefined);
});
