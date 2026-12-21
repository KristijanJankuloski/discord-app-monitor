import { statSync, writeFileSync } from 'node:fs';

// The file is refreshed only while isHealthy() is true, so an unhealthy bot lets it age and Docker reports it unhealthy.
export function startHeartbeat(filePath: string, intervalMs: number, isHealthy: () => boolean = () => true): () => void {
  const beat = (): void => {
    if (!isHealthy()) return;
    try {
      writeFileSync(filePath, String(Date.now()));
    } catch {
      // A failed write simply lets the file age; the healthcheck then fails.
    }
  };
  beat();
  const timer: NodeJS.Timeout = setInterval(beat, intervalMs);
  timer.unref();
  return (): void => clearInterval(timer);
}

export function heartbeatFresh(filePath: string, maxAgeMs: number, nowMs: number): boolean {
  try {
    return nowMs - statSync(filePath).mtimeMs <= maxAgeMs;
  } catch {
    return false;
  }
}
