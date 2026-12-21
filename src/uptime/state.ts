import type { EndpointState } from '../db/uptime-repo.ts';
import type { CheckResult } from './checker.ts';
import { describeFailure } from './checker.ts';

export type Transition = 'went-down' | 'recovered' | null;

// Pure state machine for one endpoint. It never touches the database or Discord.
export function applyCheck(
  state: EndpointState,
  result: CheckResult,
  nowMs: number,
  failureThreshold: number,
): { state: EndpointState; transition: Transition } {
  if (state.status === 'paused') return { state, transition: null };

  if (result.ok) {
    return {
      state: { status: 'up', consecutiveFailures: 0, lastCheckedAt: nowMs, lastReason: null, downSince: null, downNotified: false },
      transition: state.status === 'down' ? 'recovered' : null,
    };
  }

  const failures: number = state.consecutiveFailures + 1;
  const reason: string = describeFailure(result);
  if (state.status === 'down') {
    return { state: { ...state, consecutiveFailures: failures, lastCheckedAt: nowMs, lastReason: reason }, transition: null };
  }
  if (failures >= failureThreshold) {
    return {
      state: { status: 'down', consecutiveFailures: failures, lastCheckedAt: nowMs, lastReason: reason, downSince: nowMs, downNotified: false },
      transition: 'went-down',
    };
  }
  return { state: { ...state, consecutiveFailures: failures, lastCheckedAt: nowMs, lastReason: reason }, transition: null };
}
