import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordNotifier } from '../../src/discord/client.ts';
import type { Notification } from '../../src/notifier.ts';

const DOWN: Notification = { kind: 'uptime-down', channelId: '123456789012345678', name: 'Site', url: 'https://example.com', reason: 'HTTP 503', at: new Date() };

test('sends the rendered payload to the channel', async () => {
  const payloads: unknown[] = [];
  const notifier = createDiscordNotifier(async (id: string) => {
    assert.equal(id, '123456789012345678');
    return { send: async (p: unknown) => { payloads.push(p); } };
  });
  await notifier.send(DOWN);
  assert.equal(payloads.length, 1);
  const p = payloads[0] as { embeds: unknown[]; allowedMentions: { parse: unknown[] } };
  assert.equal(p.embeds.length, 1);
  assert.deepEqual(p.allowedMentions, { parse: [] });
});

test('rejects when the channel cannot be fetched', async () => {
  const notifier = createDiscordNotifier(async () => null);
  await assert.rejects(() => notifier.send(DOWN), /channel/i);
});

test('rejects when fetching the channel throws', async () => {
  const notifier = createDiscordNotifier(async () => { throw new Error('Missing Access'); });
  await assert.rejects(() => notifier.send(DOWN), /Missing Access/);
});

test('rejects when send throws', async () => {
  const notifier = createDiscordNotifier(async () => ({ send: async () => { throw new Error('Missing Permissions'); } }));
  await assert.rejects(() => notifier.send(DOWN), /Missing Permissions/);
});
