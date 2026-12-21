import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCheck } from '../../src/uptime/state.ts';
import type { EndpointState } from '../../src/db/uptime-repo.ts';
import type { CheckResult } from '../../src/uptime/checker.ts';

const FRESH: EndpointState = { status: 'up', consecutiveFailures: 0, lastCheckedAt: null, lastReason: null, downSince: null, downNotified: false };
const FAIL: CheckResult = { ok: false, kind: 'status', detail: 'HTTP 503' };
const OK: CheckResult = { ok: true, status: 200 };

test('two failures stay up and the third goes down with transition went-down', () => {
  let s: EndpointState = FRESH;
  const t: Array<string | null> = [];
  for (let i = 1; i <= 3; i++) {
    const r = applyCheck(s, FAIL, i * 1000, 3);
    s = r.state;
    t.push(r.transition);
  }
  assert.deepEqual(t, [null, null, 'went-down']);
  assert.equal(s.status, 'down');
  assert.equal(s.downSince, 3000);
  assert.equal(s.lastReason, 'HTTP 503');
  assert.equal(s.downNotified, false);
});

test('a success between failures resets the count', () => {
  let s: EndpointState = FRESH;
  s = applyCheck(s, FAIL, 1, 3).state;
  s = applyCheck(s, FAIL, 2, 3).state;
  s = applyCheck(s, OK, 3, 3).state;
  s = applyCheck(s, FAIL, 4, 3).state;
  assert.equal(s.status, 'up');
  assert.equal(s.consecutiveFailures, 1);
});

test('success after down gives recovered and clears downSince', () => {
  const down: EndpointState = { ...FRESH, status: 'down', consecutiveFailures: 5, downSince: 10, downNotified: true };
  const r = applyCheck(down, OK, 99, 3);
  assert.equal(r.transition, 'recovered');
  assert.equal(r.state.status, 'up');
  assert.equal(r.state.downSince, null);
  assert.equal(r.state.consecutiveFailures, 0);
  assert.equal(r.state.lastCheckedAt, 99);
});

test('down stays down without a second transition and keeps downSince', () => {
  const down: EndpointState = { ...FRESH, status: 'down', consecutiveFailures: 3, downSince: 10, downNotified: true };
  const r = applyCheck(down, FAIL, 50, 3);
  assert.equal(r.transition, null);
  assert.equal(r.state.downSince, 10);
  assert.equal(r.state.downNotified, true);
});

test('paused state is unchanged by applyCheck', () => {
  const paused: EndpointState = { ...FRESH, status: 'paused' };
  const r = applyCheck(paused, FAIL, 1, 3);
  assert.deepEqual(r.state, paused);
  assert.equal(r.transition, null);
});

test('a threshold of 1 goes down on the first failure', () => {
  assert.equal(applyCheck(FRESH, FAIL, 1, 1).transition, 'went-down');
});
