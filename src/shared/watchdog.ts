export interface WatchdogOptions {
  isHealthy(): boolean;
  maxUnhealthyMs: number;
  onStuck(unhealthyForMs: number): void;
  now?: () => number;
}

// Plain Docker only marks an unhealthy container as unhealthy; `restart: unless-stopped` acts when the
// process exits. So the process watches itself and exits when it has been unhealthy for too long.
export function createWatchdog(opts: WatchdogOptions): { check(): void } {
  const now: () => number = opts.now ?? Date.now;
  let unhealthySince: number | null = null;
  let fired = false;
  return {
    check(): void {
      if (opts.isHealthy()) {
        unhealthySince = null;
        fired = false;
        return;
      }
      const t: number = now();
      unhealthySince ??= t;
      const unhealthyFor: number = t - unhealthySince;
      if (unhealthyFor > opts.maxUnhealthyMs && !fired) {
        fired = true;
        opts.onStuck(unhealthyFor);
      }
    },
  };
}

export function startWatchdog(opts: WatchdogOptions, checkEveryMs: number): () => void {
  const dog = createWatchdog(opts);
  const timer: NodeJS.Timeout = setInterval(() => dog.check(), checkEveryMs);
  timer.unref();
  return (): void => clearInterval(timer);
}
