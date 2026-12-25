import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderNotification, formatDuration } from '../../src/discord/format.ts';
import type { Notification } from '../../src/notifier.ts';
import type { APIEmbed } from 'discord.js';

function issue(over: Partial<Extract<Notification, { kind: 'sentry-issue' }>> = {}): Notification {
  return {
    kind: 'sentry-issue', channelId: '1', monitorName: 'm', projectSlug: 'proj', level: 'error',
    title: 'Boom', firstSeen: new Date('2026-01-02T03:04:05Z'), eventCount: 7, url: 'https://sentry.example.com/issues/1/', ...over,
  };
}

function totalChars(e: APIEmbed): number {
  return (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.text.length ?? 0) +
    (e.fields ?? []).reduce((n: number, f) => n + f.name.length + f.value.length, 0);
}

test('renderNotification sets allowedMentions.parse to []', () => {
  const r = renderNotification(issue());
  assert.deepEqual(r.allowedMentions, { parse: [] });
});

test('sentry issue embed shows project, level, count, first-seen timestamp and link', () => {
  const e: APIEmbed = renderNotification(issue()).embeds[0]!;
  const all: string = JSON.stringify(e);
  assert.ok(all.includes('proj'));
  assert.ok(all.includes('error'));
  assert.ok(all.includes('7'));
  assert.ok(all.includes('<t:1767323045'));
  assert.equal(e.url, 'https://sentry.example.com/issues/1/');
});

test('a title of @everyone does not survive into the embed', () => {
  const all: string = JSON.stringify(renderNotification(issue({ title: '@everyone [x](http://evil.example)' })).embeds[0]);
  assert.ok(!all.includes('@everyone'));
  assert.ok(!all.includes(']('.concat('http://evil')));
});

test('empty title renders a placeholder', () => {
  const e: APIEmbed = renderNotification(issue({ title: '' })).embeds[0]!;
  assert.ok((e.title ?? '').length > 0);
});

test('a 5000 char title fits Discord embed limits', () => {
  const e: APIEmbed = renderNotification(issue({ title: 'x'.repeat(5000) })).embeds[0]!;
  assert.ok((e.title ?? '').length <= 256);
  assert.ok(totalChars(e) <= 6000);
});

test('a non-http permalink is not used as the embed url', () => {
  const e: APIEmbed = renderNotification(issue({ url: 'javascript:alert(1)' })).embeds[0]!;
  assert.equal(e.url, undefined);
});

test('summary lists at most 10 items and states the total', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ projectSlug: 'p', level: 'error', title: `t${i}`, url: `https://s.example.com/${i}` }));
  const e: APIEmbed = renderNotification({ kind: 'sentry-summary', channelId: '1', monitorName: 'm', total: 30, items }).embeds[0]!;
  const lines: string[] = (e.description ?? '').split('\n').filter((l: string) => l.startsWith('•'));
  assert.equal(lines.length, 10);
  assert.ok(JSON.stringify(e).includes('30'));
  assert.ok(totalChars(e) <= 6000);
});

test('uptime-down embed contains name, url, reason and a Discord timestamp', () => {
  const n: Notification = { kind: 'uptime-down', channelId: '1', name: 'Site', url: 'https://example.com/health', reason: 'HTTP 503', at: new Date('2026-01-02T03:04:05Z') };
  const all: string = JSON.stringify(renderNotification(n).embeds[0]);
  for (const s of ['Site', 'example.com', 'HTTP 503', '<t:1767323045']) assert.ok(all.includes(s), s);
});

test('uptime-up shows a human duration', () => {
  const n: Notification = { kind: 'uptime-up', channelId: '1', name: 'Site', url: 'https://example.com', downForMs: 3_723_000, at: new Date() };
  assert.ok(JSON.stringify(renderNotification(n).embeds[0]).includes('1h 2m 3s'));
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(125_000), '2m 5s');
});

test('a bare URL in a summary title is shown as code, not as a clickable link', () => {
  const items = [{ projectSlug: 'p', level: 'error', title: 'visit https://evil.example/login now', url: 'https://s.example.com/1' }];
  const e: APIEmbed = renderNotification({ kind: 'sentry-summary', channelId: '1', monitorName: 'm', total: 1, items }).embeds[0]!;
  assert.ok((e.description ?? '').includes('`visit https://evil.example/login now`'));
});

test('empty level or project never produces an empty embed field value', () => {
  const e: APIEmbed = renderNotification(issue({ level: '', projectSlug: '', monitorName: '' })).embeds[0]!;
  for (const f of e.fields ?? []) assert.ok(f.value.length > 0, f.name);
  assert.ok((e.footer?.text ?? 'x').length > 0);
});

test('uptime URLs are shown as code so they copy cleanly', () => {
  const n: Notification = { kind: 'uptime-down', channelId: '1', name: 'Site', url: 'https://example.com/a_b', reason: 'HTTP 503', at: new Date() };
  assert.ok(JSON.stringify(renderNotification(n).embeds[0]).includes('`https://example.com/a_b`'));
});

test('certificate-expiring embed is orange and shows name, url and expiry date', () => {
  const n: Notification = { kind: 'certificate-expiring', channelId: '1', name: 'Site @everyone', url: 'https://example.com/a_b', expiresAt: new Date('2026-01-02T03:04:05Z') };
  const e: APIEmbed = renderNotification(n).embeds[0]!;
  const all: string = JSON.stringify(e);
  assert.equal(e.color, 0xe67e22);
  for (const s of ['Site', '`https://example.com/a_b`', '<t:1767323045:F>']) assert.ok(all.includes(s), s);
  assert.ok(!all.includes('@everyone'));
});
