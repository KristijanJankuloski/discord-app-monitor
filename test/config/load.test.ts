import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, collectSecrets } from '../../src/config/load.ts';

const MINIMAL = `
discord:
  guildId: "111111111111111111"
  allowedRoleIds: ["222222222222222222"]
sentry:
  monitors:
    - name: first
      baseUrl: https://sentry.example.com
      organization: org
      projects: [proj]
      credential: first
      channelId: "333333333333333333"
`;

function writeYaml(yaml: string): string {
  const p: string = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'config.yaml');
  writeFileSync(p, yaml);
  return p;
}

const ENV = { DISCORD_TOKEN: 'discord-secret', SENTRY_TOKEN_FIRST: 'sentry-secret', DATA_DIR: '/tmp/data' };

test('loads a valid config and applies defaults', () => {
  const c = loadConfig(ENV, writeYaml(MINIMAL));
  assert.equal(c.guildId, '111111111111111111');
  assert.equal(c.dataDir, '/tmp/data');
  assert.equal(c.sentryPollSeconds, 120);
  assert.equal(c.uptime.defaultIntervalSeconds, 60);
  assert.equal(c.uptime.minIntervalSeconds, 30);
  assert.equal(c.uptime.defaultTimeoutSeconds, 10);
  assert.equal(c.uptime.failureThreshold, 3);
  assert.equal(c.uptime.certWarningDays, 14);
  assert.equal(c.uptime.recoveryMessages, true);
  assert.equal(c.uptime.maxEndpoints, 25);
  assert.equal(c.uptime.maxBodyBytes, 16384);
  assert.deepEqual(c.uptime.allowedHosts, []);
  assert.equal(c.sentryMonitors[0]!.minLevel, 'error');
  assert.equal(c.sentryMonitors[0]!.includeRegressions, true);
  assert.equal(c.sentryTokens['first'], 'sentry-secret');
  assert.deepEqual(collectSecrets(c).sort(), ['discord-secret', 'sentry-secret']);
});

test('fails when DISCORD_TOKEN is missing', () => {
  assert.throws(() => loadConfig({ SENTRY_TOKEN_FIRST: 'x' }, writeYaml(MINIMAL)), /DISCORD_TOKEN/);
});

test("fails naming SENTRY_TOKEN_FIRST when a monitor's credential has no env var", () => {
  assert.throws(() => loadConfig({ DISCORD_TOKEN: 'd' }, writeYaml(MINIMAL)), /SENTRY_TOKEN_FIRST/);
});

test('error messages never contain secret values', () => {
  try {
    loadConfig({ DISCORD_TOKEN: 'discord-secret' }, writeYaml(MINIMAL));
    assert.fail('should throw');
  } catch (e) {
    assert.ok(!(e as Error).message.includes('discord-secret'));
  }
});

test('rejects empty allowedRoleIds', () => {
  const y: string = MINIMAL.replace('["222222222222222222"]', '[]');
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /allowedRoleIds/);
});

test('rejects a minimum interval below 30', () => {
  const y: string = MINIMAL + '\nuptime:\n  minIntervalSeconds: 10\n';
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /minIntervalSeconds/);
});

test('rejects a monitor with no projects', () => {
  const y: string = MINIMAL.replace('[proj]', '[]');
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /projects/);
});

test('rejects non-numeric guild id', () => {
  const y: string = MINIMAL.replace('"111111111111111111"', '"not-a-number"');
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /guildId/);
});

test('rejects an unquoted numeric guild id with a hint to quote it', () => {
  const y: string = MINIMAL.replace('"111111111111111111"', '111111111111111111');
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /quote/i);
});

test('rejects an unknown minLevel', () => {
  const y: string = MINIMAL.replace('channelId:', 'minLevel: loud\n      channelId:');
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /minLevel/);
});

test('rejects duplicate monitor names', () => {
  const second: string = MINIMAL.split('sentry:\n  monitors:\n')[1]!;
  const y: string = MINIMAL + second;
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /duplicate/i);
});

test('config.example.yaml loads with a fake env', () => {
  const c = loadConfig({ DISCORD_TOKEN: 'd', SENTRY_TOKEN_EXAMPLE: 's' }, 'config.example.yaml');
  assert.equal(c.sentryMonitors.length, 1);
});

test('rejects an http Sentry baseUrl so the bearer token is never sent in clear text', () => {
  const y: string = MINIMAL.replace('https://sentry.example.com', 'http://sentry.example.com');
  assert.throws(() => loadConfig(ENV, writeYaml(y)), /https/i);
});

test('certWarningDays accepts 0 and rejects a negative number', () => {
  const withDays = (days: number): string => writeYaml(MINIMAL + `\nuptime:\n  certWarningDays: ${days}\n`);
  assert.equal(loadConfig(ENV, withDays(0)).uptime.certWarningDays, 0);
  assert.throws(() => loadConfig(ENV, withDays(-1)), /certWarningDays/);
});
