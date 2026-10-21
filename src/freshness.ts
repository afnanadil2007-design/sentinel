import type { Action, Monitor, Observation } from './types.js';
/** Age is inclusive at the boundary. Long check intervals never authorize day-old actions. */
export function freshnessLimit(intervalMs: number, action: Action): number {
    return action === 'monitor.pause'
        ? Math.min(300000, Math.max(60000, intervalMs * 2))
        : Math.min(1800000, Math.max(600000, intervalMs * 3));
}
export function evidenceReadiness(observations: Observation[], monitor: Monitor | null, action: Action, now: number): {
    ready: boolean;
    reason: string;
    maxAgeMs: number;
} {
    const maxAgeMs = monitor ? freshnessLimit(monitor.intervalMs, action) : 0;
    const latest = observations[0];
    if (!monitor || !latest || latest.provenance !== 'verified' || latest.revision !== monitor.revision) {
        return { ready: false, reason: 'Evidence ownership is unverified. Collect new checks.', maxAgeMs };
    }
    const age = now - latest.at;
    if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) {
        return { ready: false, reason: 'Evidence is stale or future-dated. Collect a fresh check before approval.', maxAgeMs };
    }
    if (latest.outcome !== 'failing') {
        return { ready: false, reason: 'Latest evidence is unknown or healthy. A current failing check is required.', maxAgeMs };
    }
    return { ready: true, reason: 'Current failing evidence is available.', maxAgeMs };
}
