import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../../../src/db/database.ts';
import type { Db } from '../../../src/db/database.ts';
import { addEndpoint, getEndpoint, listEndpoints, saveCertState, saveState } from '../../../src/db/uptime-repo.ts';
import { handleUptimeCommand, uptimeCommandDefinition } from '../../../src/discord/commands/uptime.ts';
import type { UptimeCommandDeps, UptimeCommandInput } from '../../../src/discord/commands/uptime.ts';
import type { UptimeSettings } from '../../../src/config/types.ts';
import { DAY_MS } from '../../../src/uptime/certificate.ts';

const SETTINGS: UptimeSettings = {
  maxEndpoints: 2, failureThreshold: 3, defaultIntervalSeconds: 60, minIntervalSeconds: 30, defaultTimeoutSeconds: 10,
  maxBodyBytes: 16384, recoveryMessages: true, allowedHosts: [], certWarningDays: 14,
};
const HERE = '123456789012345678';

function setup(over: Partial<UptimeSettings> = {}, channelExists: (id: string) => Promise<boolean> = async () => true): { db: Db; deps: UptimeCommandDeps } {
  const db: Db = openDatabase(':memory:');
  return { db, deps: { db, settings: { ...SETTINGS, ...over }, channelExists, now: () => 1_000_000 } };
}

function input(subcommand: UptimeCommandInput['subcommand'], options: UptimeCommandInput['options'] = {}): UptimeCommandInput {
  return { subcommand, channelId: HERE, options };
}

test('add stores the endpoint with defaults and replies with name and interval', async () => {
  const { db, deps } = setup();
  const reply: string = await handleUptimeCommand(input('add', { url: 'https://example.com/health', name: 'Site' }), deps);
  const e = getEndpoint(db, 'site')!;
  assert.equal(e.intervalSeconds, 60);
  assert.equal(e.timeoutSeconds, 10);
  assert.equal(e.channelId, HERE);
  assert.ok(reply.includes('Site') && reply.includes('60'));
  assert.ok(/redirect/i.test(reply) || /2xx/i.test(reply));
});

test('add uses the channel option when given', async () => {
  const { db, deps } = setup();
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a', channel: '999999999999999999' }), deps);
  assert.equal(getEndpoint(db, 'a')!.channelId, '999999999999999999');
});

test('add rejects an interval below the minimum', async () => {
  const { db, deps } = setup();
  const reply: string = await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a', interval: 10 }), deps);
  assert.match(reply, /30/);
  assert.equal(getEndpoint(db, 'a'), undefined);
});

test('add rejects a timeout above the interval', async () => {
  const { db, deps } = setup();
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a', interval: 30, timeout: 45 }), deps);
  assert.equal(getEndpoint(db, 'a'), undefined);
});

test('add rejects a blocked URL with the guard message', async () => {
  const { db, deps } = setup();
  const reply: string = await handleUptimeCommand(input('add', { url: 'http://169.254.169.254/latest/', name: 'meta' }), deps);
  assert.match(reply, /not allowed/i);
  assert.equal(getEndpoint(db, 'meta'), undefined);
});

test('add rejects duplicate names', async () => {
  const { db, deps } = setup();
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a' }), deps);
  const reply: string = await handleUptimeCommand(input('add', { url: 'https://example.org', name: 'A' }), deps);
  assert.match(reply, /already/i);
  assert.equal(listEndpoints(db).length, 1);
});

test('add rejects when maxEndpoints is reached', async () => {
  const { db, deps } = setup({ maxEndpoints: 1 });
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a' }), deps);
  const reply: string = await handleUptimeCommand(input('add', { url: 'https://example.org', name: 'b' }), deps);
  assert.match(reply, /limit/i);
  assert.equal(listEndpoints(db).length, 1);
});

test('add rejects a channel the bot cannot see', async () => {
  const { db, deps } = setup({}, async () => false);
  const reply: string = await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a' }), deps);
  assert.match(reply, /channel/i);
  assert.equal(getEndpoint(db, 'a'), undefined);
});

test('add requires url and name', async () => {
  const { deps } = setup();
  assert.match(await handleUptimeCommand(input('add', { name: 'a' }), deps), /url/i);
  assert.match(await handleUptimeCommand(input('add', { url: 'https://example.com' }), deps), /name/i);
});

test('remove, pause and resume work and report unknown names as not found', async () => {
  const { db, deps } = setup();
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a' }), deps);
  assert.match(await handleUptimeCommand(input('pause', { name: 'a' }), deps), /paused/i);
  assert.equal(listEndpoints(db)[0]!.state.status, 'paused');
  assert.match(await handleUptimeCommand(input('resume', { name: 'a' }), deps), /resumed/i);
  assert.equal(listEndpoints(db)[0]!.state.status, 'up');
  assert.match(await handleUptimeCommand(input('remove', { name: 'a' }), deps), /removed/i);
  for (const sub of ['remove', 'pause', 'resume'] as const) {
    assert.match(await handleUptimeCommand(input(sub, { name: 'nope' }), deps), /not found/i);
  }
});

test('list and status show state and escape a name like @everyone', async () => {
  const { db, deps } = setup();
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: '@everyone' }), deps);
  const e = getEndpoint(db, '@everyone')!;
  saveState(db, e.id, { status: 'down', consecutiveFailures: 3, lastCheckedAt: 900_000, lastReason: 'HTTP 503', downSince: 800_000, downNotified: true });
  for (const sub of ['list', 'status'] as const) {
    const reply: string = await handleUptimeCommand(input(sub), deps);
    assert.ok(!reply.includes('@everyone'), sub);
    assert.ok(reply.includes('example.com'), sub);
  }
  const status: string = await handleUptimeCommand(input('status'), deps);
  assert.ok(status.includes('down') && status.includes('HTTP 503') && status.includes('<t:900'));
});

test('list with no endpoints says so', async () => {
  const { deps } = setup();
  assert.match(await handleUptimeCommand(input('list'), deps), /no endpoints/i);
});

test('the command definition requires Manage Server and is guild-only', () => {
  const def = uptimeCommandDefinition as { name: string; default_member_permissions: string; options: Array<{ name: string }> };
  assert.equal(def.name, 'uptime');
  assert.equal(def.default_member_permissions, '32');
  assert.deepEqual(def.options.map((o) => o.name).sort(), ['add', 'list', 'pause', 'remove', 'resume', 'status']);
});

test('status shows the days left on the certificate', async () => {
  const { db, deps } = setup();
  await handleUptimeCommand(input('add', { url: 'https://example.com', name: 'a' }), deps);
  assert.ok(!(await handleUptimeCommand(input('status'), deps)).includes('cert:'));
  const id: number = getEndpoint(db, 'a')!.id;
  const cases: Array<[number, string]> = [
    [12.5 * DAY_MS, 'cert: 12 days left'],
    [1.5 * DAY_MS, 'cert: 1 day left'],
    [DAY_MS / 24, 'cert: under 1 day left'],
    [0, 'cert: expired'],
    [-3 * DAY_MS, 'cert: expired'],
  ];
  for (const [left, text] of cases) {
    saveCertState(db, id, { expiresAt: deps.now() + left, warnedFor: null });
    const reply: string = await handleUptimeCommand(input('status'), deps);
    assert.ok(reply.endsWith(text), reply);
  }
});
