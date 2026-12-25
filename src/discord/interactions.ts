import { ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import type { Config } from '../config/types.ts';
import type { Logger } from '../shared/logger.ts';
import { isAuthorized } from './permissions.ts';
import { handleUptimeCommand } from './commands/uptime.ts';
import type { UptimeCommandDeps, UptimeCommandInput } from './commands/uptime.ts';

export interface MinimalInteraction {
  commandName: string;
  guildId: string | null;
  channelId: string | null;
  roleIds: string[];
  subcommand: string;
  options: UptimeCommandInput['options'];
  // Replies are always ephemeral and never ping. Can be called more than once.
  reply(o: { content: string; allowedMentions: { parse: [] } }): Promise<unknown>;
}

const SUBCOMMANDS: ReadonlySet<string> = new Set(['add', 'remove', 'list', 'pause', 'resume', 'status']);
const NO_MENTIONS: { parse: [] } = { parse: [] };
const MAX_MESSAGE_LENGTH = 1900;

// Splits on line breaks, so a long endpoint list is sent whole instead of losing its last rows.
function splitMessage(content: string): string[] {
  const parts: string[] = [];
  for (const line of content.split('\n')) {
    const last: string | undefined = parts.at(-1);
    if (last !== undefined && last.length + 1 + line.length <= MAX_MESSAGE_LENGTH) parts[parts.length - 1] = `${last}\n${line}`;
    else parts.push(line);
  }
  return parts;
}

// Converts a real discord.js interaction into the plain shape the router tests against.
export function toMinimal(raw: unknown): MinimalInteraction | null {
  if (!(raw instanceof ChatInputCommandInteraction)) return null;
  const member = raw.member;
  const roles: unknown = member !== null && 'roles' in member ? member.roles : undefined;
  const roleIds: string[] = Array.isArray(roles) ? (roles as string[]) : roles !== undefined && roles !== null && 'cache' in (roles as object) ? [...(roles as { cache: Map<string, unknown> }).cache.keys()] : [];
  const options: UptimeCommandInput['options'] = {};
  const url: string | null = raw.options.getString('url');
  const name: string | null = raw.options.getString('name');
  const interval: number | null = raw.options.getInteger('interval');
  const timeout: number | null = raw.options.getInteger('timeout');
  const channel = raw.options.getChannel('channel');
  if (url !== null) options.url = url;
  if (name !== null) options.name = name;
  if (interval !== null) options.interval = interval;
  if (timeout !== null) options.timeout = timeout;
  if (channel !== null) options.channel = channel.id;
  return {
    commandName: raw.commandName,
    guildId: raw.guildId,
    channelId: raw.channelId,
    roleIds,
    subcommand: raw.options.getSubcommand(false) ?? '',
    options,
    reply: (o) => {
      const message = { content: o.content, allowedMentions: o.allowedMentions, flags: MessageFlags.Ephemeral } as const;
      return raw.replied ? raw.followUp(message) : raw.reply(message);
    },
  };
}

export async function routeInteraction(
  i: MinimalInteraction,
  deps: { config: Config; command: UptimeCommandDeps; log: Logger },
): Promise<void> {
  if (i.commandName !== 'uptime') return;
  // Commands from other servers or DMs get no reply at all.
  if (i.guildId !== deps.config.guildId) return;

  const reply = (content: string): Promise<unknown> => i.reply({ content, allowedMentions: NO_MENTIONS });

  if (!isAuthorized({ guildId: i.guildId, roleIds: i.roleIds }, deps.config)) {
    await reply('You are not allowed to use this command.');
    return;
  }
  try {
    if (!SUBCOMMANDS.has(i.subcommand) || i.channelId === null) throw new Error(`unsupported command shape: ${i.subcommand}`);
    const content: string = await handleUptimeCommand(
      { subcommand: i.subcommand as UptimeCommandInput['subcommand'], channelId: i.channelId, options: i.options },
      deps.command,
    );
    for (const part of splitMessage(content)) await reply(part);
  } catch (e) {
    deps.log.error('uptime command failed', { subcommand: i.subcommand, error: e instanceof Error ? e.message : String(e) });
    await reply('Something went wrong running that command. It has been logged.');
  }
}
