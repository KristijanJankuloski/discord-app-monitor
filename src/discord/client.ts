import { Client, Events, GatewayIntentBits, REST, Routes } from 'discord.js';
import type { Notification, Notifier } from '../notifier.ts';
import type { Config } from '../config/types.ts';
import type { Logger } from '../shared/logger.ts';
import { renderNotification } from './format.ts';

export interface SendableChannel {
  send(payload: unknown): Promise<unknown>;
}

// Rejects when the channel is missing or the send fails, so callers keep the item unannounced and retry.
export function createDiscordNotifier(fetchChannel: (id: string) => Promise<SendableChannel | null>): Notifier {
  return {
    async send(notification: Notification): Promise<void> {
      const channel: SendableChannel | null = await fetchChannel(notification.channelId);
      if (channel === null) throw new Error(`Discord channel ${notification.channelId} is not available to the bot`);
      await channel.send(renderNotification(notification));
    },
  };
}

export interface DiscordConnection {
  notifier: Notifier;
  channelExists(id: string): Promise<boolean>;
  isReady(): boolean;
  registerCommands(definitions: unknown[]): Promise<void>;
  stop(): Promise<void>;
}

// Rate limits: the discord.js REST layer reads Retry-After on HTTP 429 and waits before retrying
// (rejectOnRateLimit defaults to null, retries 3), so no extra handling is added here.
export async function connectDiscord(
  config: Config,
  onInteraction: (interaction: unknown) => Promise<void>,
  log: Logger,
): Promise<DiscordConnection> {
  const client: Client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.on(Events.InteractionCreate, (interaction: unknown) => {
    onInteraction(interaction).catch((e: unknown) => {
      log.error('interaction handler failed', { error: e instanceof Error ? e.message : String(e) });
    });
  });
  client.on(Events.Error, (e: Error) => log.error('discord client error', { error: e.message }));

  const ready: Promise<void> = new Promise<void>((resolve) => client.once(Events.ClientReady, () => resolve()));
  await client.login(config.discordToken);
  await ready;
  log.info('discord connected');

  const notifier: Notifier = createDiscordNotifier(async (id: string): Promise<SendableChannel | null> => {
    const channel = await client.channels.fetch(id);
    return channel !== null && channel.isSendable() ? (channel as unknown as SendableChannel) : null;
  });

  return {
    notifier,
    isReady: (): boolean => client.isReady(),
    async channelExists(id: string): Promise<boolean> {
      try {
        const channel = await client.channels.fetch(id);
        return channel !== null && channel.isSendable();
      } catch {
        return false;
      }
    },
    async registerCommands(definitions: unknown[]): Promise<void> {
      const appId: string | undefined = client.application?.id;
      if (appId === undefined) throw new Error('Discord application id is not available');
      const rest: REST = new REST().setToken(config.discordToken);
      await rest.put(Routes.applicationGuildCommands(appId, config.guildId), { body: definitions });
      log.info('slash commands registered', { count: definitions.length });
    },
    async stop(): Promise<void> {
      await client.destroy();
    },
  };
}
