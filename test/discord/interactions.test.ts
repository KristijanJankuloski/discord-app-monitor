import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../src/db/database.ts';
import { routeInteraction } from '../../src/discord/interactions.ts';
import type { MinimalInteraction } from '../../src/discord/interactions.ts';
import type { Config } from '../../src/config/types.ts';
import { createLogger } from '../../src/shared/logger.ts';

const GUILD = '111111111111111111';
const ROLE = '222222222222222222';

const CONFIG = {
  guildId: GUILD, allowedRoleIds: [ROLE],
  uptime: { maxEndpoints: 5, failureThreshold: 3, defaultIntervalSeconds: 60, minIntervalSeconds: 30, defaultTimeoutSeconds: 10, maxBodyBytes: 16384, recoveryMessages: true, allowedHosts: [] },
} as unknown as Config;

function fake(over: Partial<MinimalInteraction> = {}): { i: MinimalInteraction; replies: Array<{ content: string; allowedMentions: { parse: [] } }> } {
  const replies: Array<{ content: string; allowedMentions: { parse: [] } }> = [];
  const i: MinimalInteraction = {
    commandName: 'uptime', guildId: GUILD, channelId: '123456789012345678', roleIds: [ROLE], subcommand: 'list', options: {},
    reply: async (o) => { replies.push(o); },
    ...over,
  };
  return { i, replies };
}

function deps(db = openDatabase(':memory:')) {
  const logs: string[] = [];
  return { logs, d: { config: CONFIG, log: createLogger([], (l: string) => logs.push(l)), command: { db, settings: CONFIG.uptime, channelExists: async () => true, now: () => 1 } } };
}

test('an authorized user gets the handler reply, with mentions disabled', async () => {
  const { i, replies } = fake();
  await routeInteraction(i, deps().d);
  assert.equal(replies.length, 1);
  assert.match(replies[0]!.content, /no endpoints/i);
  assert.deepEqual(replies[0]!.allowedMentions, { parse: [] });
});

test('a user without an allowed role is refused and the handler is not called', async () => {
  const { i, replies } = fake({ roleIds: ['999999999999999999'], subcommand: 'add', options: { url: 'https://example.com', name: 'x' } });
  const { d } = deps();
  await routeInteraction(i, d);
  assert.equal(replies.length, 1);
  assert.match(replies[0]!.content, /not allowed/i);
  const n = d.command.db.prepare('SELECT COUNT(*) AS n FROM uptime_endpoints').get() as { n: number };
  assert.equal(n.n, 0);
});

test('an interaction from another guild or a DM is ignored without a reply', async () => {
  for (const guildId of ['444444444444444444', null]) {
    const { i, replies } = fake({ guildId });
    await routeInteraction(i, deps().d);
    assert.equal(replies.length, 0);
  }
});

test('other commands are ignored', async () => {
  const { i, replies } = fake({ commandName: 'ping' });
  await routeInteraction(i, deps().d);
  assert.equal(replies.length, 0);
});

test('a handler that throws replies with a generic error and logs', async () => {
  const db = openDatabase(':memory:');
  db.close();
  const { i, replies } = fake();
  const { d, logs } = deps(db);
  await routeInteraction(i, d);
  assert.equal(replies.length, 1);
  assert.match(replies[0]!.content, /went wrong/i);
  assert.ok(logs.some((l: string) => l.includes('error')));
});

test('an unknown subcommand gets the generic error, not a crash', async () => {
  const { i, replies } = fake({ subcommand: 'explode' });
  await routeInteraction(i, deps().d);
  assert.equal(replies.length, 1);
});
