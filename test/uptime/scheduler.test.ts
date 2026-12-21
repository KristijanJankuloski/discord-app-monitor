import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/db/database.ts';
import type { Db } from '../../src/db/database.ts';
import { addEndpoint, listEndpoints, setPaused } from '../../src/db/uptime-repo.ts';
import { runDueChecks } from '../../src/uptime/scheduler.ts';
import type { CheckResult, CheckOptions } from '../../src/uptime/checker.ts';
import type { Notification, Notifier } from '../../src/notifier.ts';
import type { UptimeSettings } from '../../src/config/types.ts';
import { createLogger } from '../../src/shared/logger.ts';

const SETTINGS: UptimeSettings = {
  maxEndpoints: 25, failureThreshold: 3, defaultIntervalSeconds: 60, minIntervalSeconds: 30, defaultTimeoutSeconds: 10,
  maxBodyBytes: 16384, recoveryMessages: true, allowedHosts: [],
};
const FAIL: CheckResult = { ok: false, kind: 'status', detail: 'HTTP 503' };
const OK: CheckResult = { ok: true, status: 200 };

function ep(name: string, interval = 60) {
  return { name, url: `https://${name}.example.com/`, channelId: '123456789012345678', intervalSeconds: interval, timeoutSeconds: 10 };
}

interface Rig {
  db: Db; sent: Notification[]; checked: string[]; clock: { now: number };
  script: Map<string, Array<CheckResult | Error>>; state: { sendFails: boolean }; settings: UptimeSettings;
  step(settings?: UptimeSettings): Promise<void>;
}

function rig(db: Db = openDatabase(':memory:')): Rig {
  const sent: Notification[] = [];
  const checked: string[] = [];
  const clock = { now: 1_000_000 };
  const script = new Map<string, Array<CheckResult | Error>>();
  const state = { sendFails: false };
  const notifier: Notifier = {
    send: async (n: Notification) => { if (state.sendFails) throw new Error('discord down'); sent.push(n); },
  };
  const check = async (o: CheckOptions): Promise<CheckResult> => {
    const name: string = new URL(o.url).hostname.split('.')[0]!;
    checked.push(name);
    const next: CheckResult | Error | undefined = script.get(name)?.shift();
    if (next instanceof Error) throw next;
    return next ?? OK;
  };
  const r: Rig = {
    db, sent, checked, clock, script, state, settings: SETTINGS,
    step: async (settings: UptimeSettings = r.settings) => {
      clock.now += 61_000;
      await runDueChecks({ db, settings, notifier, log: createLogger([], () => {}), check, now: () => clock.now });
    },
  };
  return r;
}

test('posts exactly one down message across five failing checks', async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('a'));
  r.script.set('a', [FAIL, FAIL, FAIL, FAIL, FAIL]);
  for (let i = 0; i < 5; i++) await r.step();
  assert.equal(r.sent.length, 1);
  const n: Notification = r.sent[0]!;
  assert.ok(n.kind === 'uptime-down' && n.reason === 'HTTP 503' && n.name === 'a');
  assert.equal(listEndpoints(r.db)[0]!.state.downNotified, true);
});

test('a failed send is retried on the next check and not marked notified', async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('a'));
  r.script.set('a', [FAIL, FAIL, FAIL, FAIL]);
  r.state.sendFails = true;
  for (let i = 0; i < 3; i++) await r.step();
  assert.equal(r.sent.length, 0);
  assert.equal(listEndpoints(r.db)[0]!.state.downNotified, false);
  r.state.sendFails = false;
  await r.step();
  assert.equal(r.sent.length, 1);
  assert.equal(listEndpoints(r.db)[0]!.state.downNotified, true);
});

test('recovery message is sent with the outage duration', async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('a'));
  r.script.set('a', [FAIL, FAIL, FAIL, OK]);
  for (let i = 0; i < 4; i++) await r.step();
  assert.equal(r.sent.length, 2);
  const up: Notification = r.sent[1]!;
  assert.ok(up.kind === 'uptime-up' && up.downForMs === 61_000);
});

test('no recovery message when recoveryMessages is false', async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('a'));
  r.script.set('a', [FAIL, FAIL, FAIL, OK]);
  const off: UptimeSettings = { ...SETTINGS, recoveryMessages: false };
  for (let i = 0; i < 4; i++) await r.step(off);
  assert.deepEqual(r.sent.map((n: Notification) => n.kind), ['uptime-down']);
});

test('no recovery message when the down message never got delivered', async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('a'));
  r.script.set('a', [FAIL, FAIL, FAIL, OK]);
  r.state.sendFails = true;
  for (let i = 0; i < 3; i++) await r.step();
  r.state.sendFails = false;
  await r.step();
  assert.equal(r.sent.length, 0);
});

test('restart mid-outage with the same database does not re-announce', async () => {
  const first: Rig = rig();
  addEndpoint(first.db, ep('a'));
  first.script.set('a', [FAIL, FAIL, FAIL]);
  for (let i = 0; i < 3; i++) await first.step();
  assert.equal(first.sent.length, 1);
  const second: Rig = rig(first.db);
  second.clock.now = first.clock.now;
  second.script.set('a', [FAIL, FAIL]);
  await second.step();
  await second.step();
  assert.equal(second.sent.length, 0);
});

test('paused endpoints are not checked', async () => {
  const r: Rig = rig();
  const e = addEndpoint(r.db, ep('a'));
  setPaused(r.db, e.id, true);
  await r.step();
  assert.deepEqual(r.checked, []);
});

test('a throwing check is treated as a failure and does not stop other endpoints', async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('a'));
  addEndpoint(r.db, ep('b'));
  r.script.set('a', [new Error('boom')]);
  await r.step();
  assert.deepEqual(r.checked.sort(), ['a', 'b']);
  const a = listEndpoints(r.db).find((x) => x.endpoint.name === 'a')!;
  assert.equal(a.state.consecutiveFailures, 1);
});

test("respects each endpoint's own interval", async () => {
  const r: Rig = rig();
  addEndpoint(r.db, ep('fast', 60));
  addEndpoint(r.db, ep('slow', 300));
  await r.step();
  assert.deepEqual(r.checked.sort(), ['fast', 'slow']);
  r.checked.length = 0;
  await r.step();
  assert.deepEqual(r.checked, ['fast']);
});

test('startUptimeScheduler reports progress on every tick, even with no endpoints', async () => {
  const { startUptimeScheduler } = await import('../../src/uptime/scheduler.ts');
  const r: Rig = rig();
  let ticks = 0;
  const stop: () => void = startUptimeScheduler({
    db: r.db, settings: SETTINGS, notifier: { send: async () => {} }, log: createLogger([], () => {}), tickMs: 10, onProgress: () => { ticks++; },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  stop();
  assert.ok(ticks >= 2, `ticks=${ticks}`);
});
