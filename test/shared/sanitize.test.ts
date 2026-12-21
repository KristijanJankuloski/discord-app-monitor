import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeDiscord, truncate } from '../../src/shared/sanitize.ts';

test('escapeDiscord neutralises @everyone and @here', () => {
  const out: string = escapeDiscord('hi @everyone and @here');
  assert.ok(!out.includes('@everyone'));
  assert.ok(!out.includes('@here'));
});

test('escapeDiscord escapes markdown links so [x](http://evil) is not active', () => {
  const out: string = escapeDiscord('[x](http://evil.example)');
  assert.ok(!out.includes(']('));
  assert.ok(out.includes('\\['));
});

test('escapeDiscord escapes <@123> user, role and channel mentions', () => {
  for (const m of ['<@123456789012345678>', '<@&123456789012345678>', '<#123456789012345678>']) {
    assert.ok(!escapeDiscord(m).includes(m), m);
  }
});

test('escapeDiscord escapes emphasis, code and quote characters', () => {
  const out: string = escapeDiscord('**bold** _i_ ~~s~~ `c` > q | s');
  for (const raw of ['**bold**', '~~s~~', '`c`']) assert.ok(!out.includes(raw), raw);
});

test('truncate never exceeds max and marks the cut', () => {
  const out: string = truncate('a'.repeat(5000), 100);
  assert.equal(out.length <= 100, true);
  assert.ok(out.endsWith('…'));
  assert.equal(truncate('short', 100), 'short');
});

import { codeSpan } from '../../src/shared/sanitize.ts';

test('codeSpan wraps text in backticks so Discord shows it as plain code, never a link', () => {
  assert.equal(codeSpan('see https://evil.example/x', 100), '`see https://evil.example/x`');
});

test('codeSpan strips backticks and newlines and truncates', () => {
  const out: string = codeSpan('a`b\nc\n\nd' + 'x'.repeat(500), 20);
  assert.ok(!out.slice(1, -1).includes('`'));
  assert.ok(!out.includes('\n'));
  assert.ok(out.length <= 22);
});

test('codeSpan gives empty text a placeholder', () => {
  assert.equal(codeSpan('   ', 10), '`(empty)`');
});
