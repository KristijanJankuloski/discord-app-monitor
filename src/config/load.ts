import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { Config, Level, SentryMonitorConfig, UptimeSettings } from './types.ts';

const LEVELS: readonly Level[] = ['debug', 'info', 'warning', 'error', 'fatal'];
const CREDENTIAL_NAME = /^[A-Za-z0-9_]+$/;

type Obj = Record<string, unknown>;

function fail(path: string, problem: string): never {
  throw new Error(`Config error at ${path}: ${problem}`);
}

function asObject(value: unknown, path: string): Obj {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected a mapping');
  return value as Obj;
}

function snowflake(value: unknown, path: string): string {
  if (typeof value === 'number') fail(path, 'ids must be quoted strings so they keep their precision, quote it');
  if (typeof value !== 'string' || !/^\d{15,25}$/.test(value)) fail(path, 'expected a Discord id (digits only, in quotes)');
  return value;
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(path, 'expected a non-empty string');
  return value.trim();
}

function integer(value: unknown, fallback: number, min: number, path: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) fail(path, `expected an integer of at least ${min}`);
  return value;
}

function bool(value: unknown, fallback: boolean, path: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(path, 'expected true or false');
  return value;
}

function stringList(value: unknown, path: string, requireOne: boolean): string[] {
  if (value === undefined && !requireOne) return [];
  if (!Array.isArray(value) || (requireOne && value.length === 0)) fail(path, requireOne ? 'expected a non-empty list' : 'expected a list');
  return (value as unknown[]).map((v: unknown, i: number) => nonEmptyString(v, `${path}[${i}]`));
}

function parseMonitor(raw: unknown, index: number): SentryMonitorConfig {
  const path = `sentry.monitors[${index}]`;
  const m: Obj = asObject(raw, path);
  const credential: string = nonEmptyString(m['credential'], `${path}.credential`);
  if (!CREDENTIAL_NAME.test(credential)) fail(`${path}.credential`, 'use letters, digits and underscores only');
  const minLevel: unknown = m['minLevel'] ?? 'error';
  if (!LEVELS.includes(minLevel as Level)) fail(`${path}.minLevel`, `expected one of ${LEVELS.join(', ')}`);
  const baseUrl: string = nonEmptyString(m['baseUrl'], `${path}.baseUrl`);
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return fail(`${path}.baseUrl`, 'expected an https URL');
  }
  if (parsed.protocol !== 'https:') fail(`${path}.baseUrl`, 'must be an https URL so the token is not sent in clear text');
  return {
    name: nonEmptyString(m['name'], `${path}.name`),
    baseUrl: baseUrl.replace(/\/+$/, ''),
    organization: nonEmptyString(m['organization'], `${path}.organization`),
    projects: stringList(m['projects'], `${path}.projects`, true),
    credential,
    channelId: snowflake(m['channelId'], `${path}.channelId`),
    minLevel: minLevel as Level,
    includeRegressions: bool(m['includeRegressions'], true, `${path}.includeRegressions`),
  };
}

function parseUptime(raw: unknown): UptimeSettings {
  const u: Obj = asObject(raw, 'uptime');
  return {
    maxEndpoints: integer(u['maxEndpoints'], 25, 1, 'uptime.maxEndpoints'),
    failureThreshold: integer(u['failureThreshold'], 3, 1, 'uptime.failureThreshold'),
    defaultIntervalSeconds: integer(u['defaultIntervalSeconds'], 60, 30, 'uptime.defaultIntervalSeconds'),
    minIntervalSeconds: integer(u['minIntervalSeconds'], 30, 30, 'uptime.minIntervalSeconds'),
    defaultTimeoutSeconds: integer(u['defaultTimeoutSeconds'], 10, 1, 'uptime.defaultTimeoutSeconds'),
    maxBodyBytes: integer(u['maxBodyBytes'], 16384, 1, 'uptime.maxBodyBytes'),
    recoveryMessages: bool(u['recoveryMessages'], true, 'uptime.recoveryMessages'),
    allowedHosts: stringList(u['allowedHosts'], 'uptime.allowedHosts', false).map((h: string) => h.toLowerCase()),
    certWarningDays: integer(u['certWarningDays'], 14, 0, 'uptime.certWarningDays'),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv, configPath: string): Config {
  const discordToken: string | undefined = env['DISCORD_TOKEN'];
  if (discordToken === undefined || discordToken === '') throw new Error('Missing environment variable DISCORD_TOKEN');

  let root: Obj;
  try {
    root = asObject(parse(readFileSync(configPath, 'utf8')), 'config');
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Config error')) throw e;
    throw new Error(`Could not read config file at ${configPath}`);
  }

  const discord: Obj = asObject(root['discord'], 'discord');
  const sentry: Obj = asObject(root['sentry'], 'sentry');
  const rawMonitors: unknown = sentry['monitors'] ?? [];
  if (!Array.isArray(rawMonitors)) fail('sentry.monitors', 'expected a list');
  const monitors: SentryMonitorConfig[] = (rawMonitors as unknown[]).map(parseMonitor);

  const seen = new Set<string>();
  for (const m of monitors) {
    if (seen.has(m.name.toLowerCase())) fail('sentry.monitors', `duplicate monitor name "${m.name}"`);
    seen.add(m.name.toLowerCase());
  }

  const sentryTokens: Record<string, string> = {};
  for (const m of monitors) {
    const variable = `SENTRY_TOKEN_${m.credential.toUpperCase()}`;
    const token: string | undefined = env[variable];
    if (token === undefined || token === '') throw new Error(`Missing environment variable ${variable} for credential "${m.credential}"`);
    sentryTokens[m.credential] = token;
  }

  return {
    discordToken,
    guildId: snowflake(discord['guildId'], 'discord.guildId'),
    allowedRoleIds: (() => {
      const ids: unknown = discord['allowedRoleIds'];
      if (!Array.isArray(ids) || ids.length === 0) fail('discord.allowedRoleIds', 'expected a non-empty list of role ids');
      return (ids as unknown[]).map((v: unknown, i: number) => snowflake(v, `discord.allowedRoleIds[${i}]`));
    })(),
    dataDir: env['DATA_DIR'] ?? './data',
    sentryPollSeconds: integer(sentry['pollIntervalSeconds'], 120, 30, 'sentry.pollIntervalSeconds'),
    sentryMonitors: monitors,
    sentryTokens,
    uptime: parseUptime(root['uptime']),
  };
}

export function collectSecrets(config: Config): string[] {
  return [config.discordToken, ...Object.values(config.sentryTokens)];
}
