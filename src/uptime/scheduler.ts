import type { Db } from '../db/database.ts';
import { dueEndpoints, saveCertState, saveState } from '../db/uptime-repo.ts';
import type { CertState, EndpointRecord, EndpointRow } from '../db/uptime-repo.ts';
import type { UptimeSettings } from '../config/types.ts';
import type { Logger } from '../shared/logger.ts';
import type { Notifier } from '../notifier.ts';
import { certWarningDue } from './certificate.ts';
import { checkEndpoint, describeFailure } from './checker.ts';
import type { CheckResult } from './checker.ts';
import { applyCheck } from './state.ts';

export interface UptimeDeps {
  db: Db;
  settings: UptimeSettings;
  notifier: Notifier;
  log: Logger;
  check?: typeof checkEndpoint;
  now?: () => number;
  tickMs?: number;
  concurrency?: number;
  // Called after every finished check and every tick, so a watchdog can tell the scheduler is alive.
  onProgress?: () => void;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// The date is recorded as warned about only after the message is delivered, so a failed send is retried.
async function handleCertificate(deps: UptimeDeps, endpoint: EndpointRow, cert: CertState, nowMs: number): Promise<void> {
  const next: CertState = { ...cert };
  if (cert.expiresAt !== null && certWarningDue(cert, nowMs, deps.settings.certWarningDays)) {
    try {
      await deps.notifier.send({
        kind: 'certificate-expiring',
        channelId: endpoint.channelId,
        name: endpoint.name,
        url: endpoint.url,
        expiresAt: new Date(cert.expiresAt),
      });
      next.warnedFor = cert.expiresAt;
    } catch (e) {
      deps.log.warn('could not send certificate warning, will retry', { endpoint: endpoint.name, error: errorMessage(e) });
    }
  }
  saveCertState(deps.db, endpoint.id, next);
}

async function checkOne(deps: UptimeDeps, { endpoint, state, cert }: EndpointRecord): Promise<void> {
  const check = deps.check ?? checkEndpoint;
  const now: () => number = deps.now ?? Date.now;

  let result: CheckResult;
  try {
    result = await check({
      url: endpoint.url,
      timeoutMs: endpoint.timeoutSeconds * 1000,
      maxBodyBytes: deps.settings.maxBodyBytes,
      allowedHosts: deps.settings.allowedHosts,
    });
  } catch (e) {
    result = { ok: false, kind: 'other', detail: errorMessage(e) };
  }

  const { state: next, transition } = applyCheck(state, result, now(), deps.settings.failureThreshold);

  // Also covers a down message that failed to send earlier: it is retried on every check until delivered.
  if (next.status === 'down' && !next.downNotified) {
    try {
      await deps.notifier.send({
        kind: 'uptime-down',
        channelId: endpoint.channelId,
        name: endpoint.name,
        url: endpoint.url,
        reason: next.lastReason ?? (result.ok ? 'unknown' : describeFailure(result)),
        at: new Date(next.downSince ?? now()),
      });
      next.downNotified = true;
    } catch (e) {
      deps.log.warn('could not send down notification, will retry', { endpoint: endpoint.name, error: errorMessage(e) });
    }
  }

  if (transition === 'recovered' && state.downNotified && deps.settings.recoveryMessages) {
    try {
      await deps.notifier.send({
        kind: 'uptime-up',
        channelId: endpoint.channelId,
        name: endpoint.name,
        url: endpoint.url,
        downForMs: now() - (state.downSince ?? now()),
        at: new Date(now()),
      });
    } catch (e) {
      deps.log.warn('could not send recovery notification', { endpoint: endpoint.name, error: errorMessage(e) });
    }
  }

  saveState(deps.db, endpoint.id, next);

  if (result.certExpiresAt !== undefined) {
    await handleCertificate(deps, endpoint, { ...cert, expiresAt: result.certExpiresAt }, now());
  }
}

// Checks every endpoint that is due. Safe to call repeatedly; an endpoint already being checked is skipped.
export async function runDueChecks(deps: UptimeDeps, inFlight: Set<number> = new Set<number>()): Promise<void> {
  const now: () => number = deps.now ?? Date.now;
  const due = dueEndpoints(deps.db, now()).filter((d) => !inFlight.has(d.endpoint.id));
  const concurrency: number = deps.concurrency ?? 5;
  let index = 0;

  async function worker(): Promise<void> {
    while (index < due.length) {
      const item = due[index++]!;
      inFlight.add(item.endpoint.id);
      try {
        await checkOne(deps, item);
      } catch (e) {
        deps.log.error('uptime check failed unexpectedly', { endpoint: item.endpoint.name, error: errorMessage(e) });
      } finally {
        inFlight.delete(item.endpoint.id);
        deps.onProgress?.();
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, () => worker()));
}

export function startUptimeScheduler(deps: UptimeDeps): () => void {
  const inFlight = new Set<number>();
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await runDueChecks(deps, inFlight);
    } catch (e) {
      deps.log.error('uptime scheduler tick failed', { error: errorMessage(e) });
    } finally {
      running = false;
      deps.onProgress?.();
    }
  };
  void tick();
  const timer: NodeJS.Timeout = setInterval(() => void tick(), deps.tickMs ?? 5000);
  return (): void => clearInterval(timer);
}
