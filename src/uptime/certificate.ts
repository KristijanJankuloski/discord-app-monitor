import type { CertState } from '../db/uptime-repo.ts';

export const DAY_MS = 86_400_000;

// "Later than", not "different from": several servers behind one name can hold different certificates,
// and alternating between their dates must not repeat the warning.
export function certWarningDue(cert: CertState, nowMs: number, warningDays: number): boolean {
  if (warningDays === 0 || cert.expiresAt === null) return false;
  if (cert.warnedFor !== null && cert.expiresAt <= cert.warnedFor) return false;
  return cert.expiresAt - nowMs <= warningDays * DAY_MS;
}
