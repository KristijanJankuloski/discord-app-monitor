import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heartbeatFresh, startHeartbeat } from '../../src/shared/heartbeat.ts';

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'hb-')), 'heartbeat');
}

test('heartbeatFresh is true for a fresh file', () => {
  const f: string = tempFile();
  writeFileSync(f, 'x');
  assert.equal(heartbeatFresh(f, 60_000, Date.now()), true);
});

test('heartbeatFresh is false for an old file', () => {
  const f: string = tempFile();
  writeFileSync(f, 'x');
  const old: Date = new Date(Date.now() - 600_000);
  utimesSync(f, old, old);
  assert.equal(heartbeatFresh(f, 60_000, Date.now()), false);
});

test('heartbeatFresh is false for a missing file', () => {
  assert.equal(heartbeatFresh(tempFile(), 60_000, Date.now()), false);
});

test('startHeartbeat writes immediately and stop is callable', () => {
  const f: string = tempFile();
  const stop: () => void = startHeartbeat(f, 60_000);
  assert.equal(heartbeatFresh(f, 60_000, Date.now()), true);
  stop();
});

test('startHeartbeat does not write while the bot reports itself unhealthy', () => {
  const f: string = tempFile();
  const stop: () => void = startHeartbeat(f, 60_000, () => false);
  assert.equal(heartbeatFresh(f, 60_000, Date.now()), false);
  stop();
});
