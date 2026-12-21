import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../../src/shared/logger.ts';

test('logger redacts secrets in message and fields', () => {
  const lines: string[] = [];
  const log = createLogger(['s3cr3t-token'], (l: string) => lines.push(l));
  log.error('failed with s3cr3t-token', { header: 'Bearer s3cr3t-token', n: 1 });
  assert.equal(lines.length, 1);
  assert.ok(!lines[0]!.includes('s3cr3t-token'));
  assert.ok(lines[0]!.includes('[redacted]'));
  assert.equal(JSON.parse(lines[0]!).level, 'error');
});

test('logger ignores empty secrets', () => {
  const lines: string[] = [];
  const log = createLogger(['', 'abc'], (l: string) => lines.push(l));
  log.info('hello world');
  assert.equal(JSON.parse(lines[0]!).msg, 'hello world');
});
