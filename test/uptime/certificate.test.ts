import { test } from 'node:test';
import assert from 'node:assert/strict';
import { certWarningDue, DAY_MS } from '../../src/uptime/certificate.ts';

const NOW = 1_000_000;
const LIMIT: number = NOW + 14 * DAY_MS;

test('a warning is due at exactly the limit and not a moment before', () => {
  assert.equal(certWarningDue({ expiresAt: LIMIT, warnedFor: null }, NOW, 14), true);
  assert.equal(certWarningDue({ expiresAt: LIMIT + 1, warnedFor: null }, NOW, 14), false);
});

test('no warning is due without a known expiry date', () => {
  assert.equal(certWarningDue({ expiresAt: null, warnedFor: null }, NOW, 14), false);
});

test('only a date later than the last one warned about is due', () => {
  assert.equal(certWarningDue({ expiresAt: LIMIT, warnedFor: LIMIT }, NOW, 14), false);
  assert.equal(certWarningDue({ expiresAt: LIMIT, warnedFor: LIMIT - DAY_MS }, NOW, 14), true);
  assert.equal(certWarningDue({ expiresAt: LIMIT - DAY_MS, warnedFor: LIMIT }, NOW, 14), false);
});

test('a setting of 0 turns the warning off', () => {
  assert.equal(certWarningDue({ expiresAt: NOW - 1, warnedFor: null }, NOW, 0), false);
});
