import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWatchdog } from '../../src/shared/watchdog.ts';

function rig(maxUnhealthyMs = 1000) {
  const clock = { now: 0 };
  const state = { healthy: true };
  const stuck: number[] = [];
  const dog = createWatchdog({ isHealthy: () => state.healthy, maxUnhealthyMs, now: () => clock.now, onStuck: (ms: number) => stuck.push(ms) });
  return { clock, state, stuck, dog };
}

test('never fires while healthy', () => {
  const r = rig();
  for (let t = 0; t < 10_000; t += 100) { r.clock.now = t; r.dog.check(); }
  assert.deepEqual(r.stuck, []);
});

test('fires once after being unhealthy longer than maxUnhealthyMs', () => {
  const r = rig(1000);
  r.state.healthy = false;
  for (let t = 0; t <= 3000; t += 100) { r.clock.now = t; r.dog.check(); }
  assert.equal(r.stuck.length, 1);
  assert.ok(r.stuck[0]! > 1000);
});

test('a recovery before the limit resets the timer', () => {
  const r = rig(1000);
  r.state.healthy = false;
  r.clock.now = 0; r.dog.check();
  r.clock.now = 900; r.dog.check();
  r.state.healthy = true;
  r.clock.now = 950; r.dog.check();
  r.state.healthy = false;
  r.clock.now = 1500; r.dog.check();
  r.clock.now = 2400; r.dog.check();
  assert.deepEqual(r.stuck, []);
  r.clock.now = 2600; r.dog.check();
  assert.equal(r.stuck.length, 1);
});
