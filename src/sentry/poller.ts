import type { Db } from '../db/database.ts';
import { getAnnounced, isBaselined, markBaselined, recordAnnounced } from '../db/announced.ts';
import type { Level, SentryMonitorConfig } from '../config/types.ts';
import type { Logger } from '../shared/logger.ts';
import type { Notifier } from '../notifier.ts';
import type { SentryClient, SentryIssue } from './client.ts';

export interface PollDeps {
  db: Db;
  monitor: SentryMonitorConfig;
  monitorId: number;
  client: SentryClient;
  notifier: Notifier;
  log: Logger;
  summaryThreshold: number;
}

const LEVEL_RANK: Record<Level, number> = { debug: 0, info: 1, warning: 2, error: 3, fatal: 4 };
const REGRESSED = 'regressed';

function rank(level: string): number {
  return level in LEVEL_RANK ? LEVEL_RANK[level as Level] : LEVEL_RANK.info;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function pollMonitor(deps: PollDeps): Promise<void> {
  const { db, monitor, monitorId, client, notifier, log } = deps;
  try {
    const fetched: SentryIssue[] = [];
    let allProjectsOk = true;
    for (const project of monitor.projects) {
      try {
        fetched.push(...(await client.listUnresolvedIssues(project)));
      } catch (e) {
        allProjectsOk = false;
        log.warn('sentry fetch failed', { monitor: monitor.name, project, error: errorMessage(e) });
      }
    }

    if (!isBaselined(db, monitorId)) {
      for (const i of fetched) {
        if (getAnnounced(db, monitorId, i.id) === undefined) recordAnnounced(db, monitorId, i.id, i.regressed ? REGRESSED : null);
      }
      if (allProjectsOk) markBaselined(db, monitorId);
      return;
    }

    const toAnnounce: SentryIssue[] = [];
    for (const i of fetched) {
      if (rank(i.level) < LEVEL_RANK[monitor.minLevel]) continue;
      const known = getAnnounced(db, monitorId, i.id);
      if (known === undefined) {
        if (i.regressed && !monitor.includeRegressions) {
          recordAnnounced(db, monitorId, i.id, REGRESSED);
          continue;
        }
        toAnnounce.push(i);
      } else if (i.regressed && known.regressionKey === null && monitor.includeRegressions) {
        toAnnounce.push(i);
      }
    }
    if (toAnnounce.length === 0) return;
    toAnnounce.sort((a: SentryIssue, b: SentryIssue) => a.firstSeen.localeCompare(b.firstSeen));

    const record = (i: SentryIssue): void => recordAnnounced(db, monitorId, i.id, i.regressed ? REGRESSED : null);

    if (toAnnounce.length > deps.summaryThreshold) {
      await notifier.send({
        kind: 'sentry-summary',
        channelId: monitor.channelId,
        monitorName: monitor.name,
        total: toAnnounce.length,
        items: toAnnounce.map((i: SentryIssue) => ({ projectSlug: i.projectSlug, level: i.level, title: i.title, url: i.permalink })),
      });
      toAnnounce.forEach(record);
      return;
    }

    // One message Discord keeps rejecting must not block the newer issues, so failures are logged and skipped.
    // A skipped issue stays unrecorded and is tried again on the next poll.
    for (const i of toAnnounce) {
      try {
        await notifier.send({
          kind: 'sentry-issue',
          channelId: monitor.channelId,
          monitorName: monitor.name,
          projectSlug: i.projectSlug,
          level: i.level,
          title: i.title,
          firstSeen: new Date(i.firstSeen),
          eventCount: i.count,
          url: i.permalink,
        });
        record(i);
      } catch (e) {
        log.warn('could not announce issue, will retry next poll', { monitor: monitor.name, issue: i.id, error: errorMessage(e) });
      }
    }
  } catch (e) {
    log.error('sentry poll failed, will retry next run', { monitor: monitor.name, error: errorMessage(e) });
  }
}

export function startSentryPolling(jobs: PollDeps[], intervalSeconds: number): () => void {
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      for (const job of jobs) await pollMonitor(job);
    } finally {
      running = false;
    }
  };
  void run();
  const timer: NodeJS.Timeout = setInterval(() => void run(), intervalSeconds * 1000);
  return (): void => clearInterval(timer);
}
