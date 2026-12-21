import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, collectSecrets } from './config/load.ts';
import type { Config } from './config/types.ts';
import { openDatabase } from './db/database.ts';
import type { Db } from './db/database.ts';
import { syncMonitors } from './db/monitors.ts';
import { connectDiscord } from './discord/client.ts';
import type { DiscordConnection } from './discord/client.ts';
import { routeInteraction, toMinimal } from './discord/interactions.ts';
import type { MinimalInteraction } from './discord/interactions.ts';
import { uptimeCommandDefinition } from './discord/commands/uptime.ts';
import { createSentryClient } from './sentry/client.ts';
import { startSentryPolling } from './sentry/poller.ts';
import type { PollDeps } from './sentry/poller.ts';
import { startUptimeScheduler } from './uptime/scheduler.ts';
import { createLogger } from './shared/logger.ts';
import type { Logger } from './shared/logger.ts';
import { startHeartbeat } from './shared/heartbeat.ts';
import { startWatchdog } from './shared/watchdog.ts';

const SUMMARY_THRESHOLD = 5;
const HEARTBEAT_INTERVAL_MS = 60_000;
// Healthy means: connected to Discord and the uptime scheduler made progress recently. The longest single
// check is the 120 s timeout cap, so 3 minutes without progress means something is stuck.
const STALE_PROGRESS_MS = 180_000;
const WATCHDOG_MAX_UNHEALTHY_MS = 300_000;
const WATCHDOG_CHECK_MS = 30_000;

export interface RunningApp {
  stop(): Promise<void>;
}

// Throws (with a message that never contains a secret) when the configuration is invalid.
export async function startApp(env: NodeJS.ProcessEnv, opts: { onStuck?: (unhealthyForMs: number) => void } = {}): Promise<RunningApp> {
  const config: Config = loadConfig(env, env['CONFIG_PATH'] ?? './config.yaml');
  const log: Logger = createLogger(collectSecrets(config));

  mkdirSync(config.dataDir, { recursive: true });
  const db: Db = openDatabase(join(config.dataDir, 'monitor.db'));
  const monitorIds: Map<string, number> = syncMonitors(db, config.sentryMonitors);

  let route: ((raw: unknown) => Promise<void>) | undefined;
  const connection: DiscordConnection = await connectDiscord(
    config,
    async (raw: unknown): Promise<void> => {
      await route?.(raw);
    },
    log,
  );
  route = async (raw: unknown): Promise<void> => {
    const interaction: MinimalInteraction | null = toMinimal(raw);
    if (interaction === null) return;
    await routeInteraction(interaction, {
      config,
      log,
      command: { db, settings: config.uptime, channelExists: connection.channelExists, now: Date.now },
    });
  };
  await connection.registerCommands([uptimeCommandDefinition]);

  const progress = { at: Date.now() };
  const isHealthy = (): boolean => connection.isReady() && Date.now() - progress.at < STALE_PROGRESS_MS;
  const stopHeartbeat: () => void = startHeartbeat(join(config.dataDir, 'heartbeat'), HEARTBEAT_INTERVAL_MS, isHealthy);
  const stopWatchdog: () => void = startWatchdog(
    {
      isHealthy,
      maxUnhealthyMs: WATCHDOG_MAX_UNHEALTHY_MS,
      onStuck: (ms: number): void => {
        log.error('unhealthy for too long, stopping so Docker restarts the container', { unhealthyForMs: ms });
        opts.onStuck?.(ms);
      },
    },
    WATCHDOG_CHECK_MS,
  );

  const jobs: PollDeps[] = config.sentryMonitors.map((monitor) => ({
    db,
    monitor,
    monitorId: monitorIds.get(monitor.name)!,
    client: createSentryClient({ baseUrl: monitor.baseUrl, token: config.sentryTokens[monitor.credential]!, organization: monitor.organization }),
    notifier: connection.notifier,
    log,
    summaryThreshold: SUMMARY_THRESHOLD,
  }));
  const stopSentry: () => void = jobs.length > 0 ? startSentryPolling(jobs, config.sentryPollSeconds) : () => {};
  const stopUptime: () => void = startUptimeScheduler({
    db,
    settings: config.uptime,
    notifier: connection.notifier,
    log,
    onProgress: (): void => {
      progress.at = Date.now();
    },
  });

  log.info('started', { sentryMonitors: jobs.length });
  return {
    async stop(): Promise<void> {
      stopSentry();
      stopUptime();
      stopHeartbeat();
      stopWatchdog();
      await connection.stop();
      db.close();
      log.info('stopped');
    },
  };
}

export async function main(env: NodeJS.ProcessEnv): Promise<void> {
  const app: RunningApp = await startApp(env, {
    onStuck: (): void => {
      process.exit(1);
    },
  });
  const shutdown = (signal: string): void => {
    console.log(JSON.stringify({ level: 'info', msg: 'shutting down', signal }));
    app.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason: unknown) => {
    console.error(JSON.stringify({ level: 'error', msg: 'unhandled rejection', error: reason instanceof Error ? reason.message : String(reason) }));
  });
}

if (import.meta.main) {
  main(process.env).catch((e: unknown) => {
    console.error(`Startup failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
