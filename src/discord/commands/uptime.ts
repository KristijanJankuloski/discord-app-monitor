import { PermissionFlagsBits, SlashCommandBuilder, InteractionContextType } from 'discord.js';
import type { Db } from '../../db/database.ts';
import { addEndpoint, countEndpoints, getEndpoint, listEndpoints, removeEndpoint, setPaused } from '../../db/uptime-repo.ts';
import type { UptimeSettings } from '../../config/types.ts';
import { DAY_MS } from '../../uptime/certificate.ts';
import { validateEndpointUrl } from '../../uptime/ssrf-guard.ts';
import { escapeDiscord, truncate } from '../../shared/sanitize.ts';

export interface UptimeCommandInput {
  subcommand: 'add' | 'remove' | 'list' | 'pause' | 'resume' | 'status';
  channelId: string;
  options: { url?: string; name?: string; interval?: number; timeout?: number; channel?: string };
}

export interface UptimeCommandDeps {
  db: Db;
  settings: UptimeSettings;
  channelExists(id: string): Promise<boolean>;
  now(): number;
}

const MAX_NAME_LENGTH = 50;
const MAX_INTERVAL_SECONDS = 86_400;

export const uptimeCommandDefinition: unknown = new SlashCommandBuilder()
  .setName('uptime')
  .setDescription('Manage uptime checks. 2xx and 3xx count as up; redirects are not followed.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) =>
    s.setName('add').setDescription('Add an endpoint. 2xx and 3xx are up; redirects are not followed.')
      .addStringOption((o) => o.setName('url').setDescription('http or https URL to check').setRequired(true))
      .addStringOption((o) => o.setName('name').setDescription('Short unique name').setRequired(true).setMaxLength(MAX_NAME_LENGTH))
      .addIntegerOption((o) => o.setName('interval').setDescription('Seconds between checks (minimum 30)').setMinValue(30).setMaxValue(MAX_INTERVAL_SECONDS))
      .addIntegerOption((o) => o.setName('timeout').setDescription('Seconds before a check counts as failed').setMinValue(1).setMaxValue(120))
      .addChannelOption((o) => o.setName('channel').setDescription('Alert channel (default: this channel)')),
  )
  .addSubcommand((s) => s.setName('remove').setDescription('Remove an endpoint').addStringOption((o) => o.setName('name').setDescription('Endpoint name').setRequired(true)))
  .addSubcommand((s) => s.setName('list').setDescription('List endpoints'))
  .addSubcommand((s) => s.setName('pause').setDescription('Pause checks for an endpoint').addStringOption((o) => o.setName('name').setDescription('Endpoint name').setRequired(true)))
  .addSubcommand((s) => s.setName('resume').setDescription('Resume checks for an endpoint').addStringOption((o) => o.setName('name').setDescription('Endpoint name').setRequired(true)))
  .addSubcommand((s) => s.setName('status').setDescription('Show the state of every endpoint'))
  .toJSON();

function safe(text: string, max = 100): string {
  return escapeDiscord(truncate(text, max));
}

async function add(input: UptimeCommandInput, deps: UptimeCommandDeps): Promise<string> {
  const { url, name: rawName, interval, timeout, channel } = input.options;
  if (url === undefined || url.trim() === '') return 'A url is required.';
  const name: string = (rawName ?? '').trim();
  if (name === '') return 'A name is required.';
  if (name.length > MAX_NAME_LENGTH) return `Names can be at most ${MAX_NAME_LENGTH} characters.`;

  const s: UptimeSettings = deps.settings;
  const intervalSeconds: number = interval ?? s.defaultIntervalSeconds;
  const timeoutSeconds: number = timeout ?? s.defaultTimeoutSeconds;
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < s.minIntervalSeconds || intervalSeconds > MAX_INTERVAL_SECONDS) {
    return `The interval must be between ${s.minIntervalSeconds} and ${MAX_INTERVAL_SECONDS} seconds.`;
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > intervalSeconds) {
    return 'The timeout must be at least 1 second and no longer than the interval.';
  }

  const checked = validateEndpointUrl(url.trim(), s.allowedHosts);
  if (!checked.ok) return checked.error;
  if (countEndpoints(deps.db) >= s.maxEndpoints) return `The endpoint limit of ${s.maxEndpoints} is reached. Remove one first.`;
  if (getEndpoint(deps.db, name) !== undefined) return `An endpoint named "${safe(name)}" already exists.`;

  const channelId: string = channel ?? input.channelId;
  let visible = false;
  try {
    visible = await deps.channelExists(channelId);
  } catch {
    visible = false;
  }
  if (!visible) return 'I cannot see that channel. Check my access to it.';

  try {
    addEndpoint(deps.db, { name, url: checked.url.href, channelId, intervalSeconds, timeoutSeconds });
  } catch {
    return `An endpoint named "${safe(name)}" already exists.`;
  }
  return `Added **${safe(name)}** (${safe(checked.url.href, 200)}), checked every ${intervalSeconds}s with a ${timeoutSeconds}s timeout. Alerts go to <#${channelId}>. 2xx and 3xx count as up and redirects are not followed.`;
}

function byName(input: UptimeCommandInput, deps: UptimeCommandDeps, action: (id: number, name: string) => string): string {
  const name: string = (input.options.name ?? '').trim();
  if (name === '') return 'A name is required.';
  const e = getEndpoint(deps.db, name);
  if (e === undefined) return `Endpoint "${safe(name)}" not found.`;
  return action(e.id, e.name);
}

function list(deps: UptimeCommandDeps): string {
  const rows = listEndpoints(deps.db);
  if (rows.length === 0) return 'No endpoints yet. Add one with /uptime add.';
  return rows
    .map(({ endpoint: e }) => `• **${safe(e.name)}** ${safe(e.url, 120)} every ${e.intervalSeconds}s → <#${e.channelId}>${e.paused ? ' (paused)' : ''}`)
    .join('\n');
}

function certText(expiresAt: number | null, nowMs: number): string {
  if (expiresAt === null) return '';
  const left: number = expiresAt - nowMs;
  if (left <= 0) return ', cert: expired';
  const days: number = Math.floor(left / DAY_MS);
  if (days === 0) return ', cert: under 1 day left';
  return `, cert: ${days} day${days === 1 ? '' : 's'} left`;
}

function status(deps: UptimeCommandDeps): string {
  const rows = listEndpoints(deps.db);
  if (rows.length === 0) return 'No endpoints yet. Add one with /uptime add.';
  const lines: string[] = rows.map(({ endpoint: e, state: st, cert }) => {
    const last: string = st.lastCheckedAt === null ? 'not checked yet' : `checked <t:${Math.floor(st.lastCheckedAt / 1000)}:R>`;
    const reason: string = st.status === 'down' && st.lastReason !== null ? ` (${safe(st.lastReason, 80)})` : '';
    return `• **${safe(e.name)}** ${safe(e.url, 80)}: ${st.status}${reason}, ${last}${certText(cert.expiresAt, deps.now())}`;
  });
  return lines.join('\n');
}

export async function handleUptimeCommand(input: UptimeCommandInput, deps: UptimeCommandDeps): Promise<string> {
  switch (input.subcommand) {
    case 'add': return add(input, deps);
    case 'remove': return byName(input, deps, (_id, name) => { removeEndpoint(deps.db, name); return `Removed **${safe(name)}**.`; });
    case 'pause': return byName(input, deps, (id, name) => { setPaused(deps.db, id, true); return `Paused **${safe(name)}**.`; });
    case 'resume': return byName(input, deps, (id, name) => { setPaused(deps.db, id, false); return `Resumed **${safe(name)}**.`; });
    case 'list': return list(deps);
    case 'status': return status(deps);
  }
}
