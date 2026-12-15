import { Store } from './store.js';
import { checkMonitor } from './network.js';
import { recordObservation } from './lifecycle.js';
import { evaluateHeartbeat } from './heartbeat.js';
export const DEFAULT_RETENTION_MS = 30 * 86_400_000;
export class Scheduler {
    lastTick: number | null = null;
    readonly startedAt: number;
    private busy = false;
    private lastPrune: number;
    constructor(private store: Store, private probe = checkMonitor, private clock = Date.now, private retentionMs = DEFAULT_RETENTION_MS) {
        this.startedAt = clock();
        this.lastPrune = this.startedAt;
    }
    async drain(): Promise<void> { while (this.busy)
        await new Promise(resolve => setTimeout(resolve, 25)); }
    async tick(): Promise<number> {
        if (this.busy)
            return 0;
        this.busy = true;
        try {
            const due = this.store.claimDue(this.clock());
            for (const { monitor, runId } of due) {
                try {
                    if (monitor.kind === 'heartbeat') {
                        const now = this.clock();
                        const result = evaluateHeartbeat(this.store, monitor, now);
                        this.store.finishRun(monitor, runId, now, result.outcome, result.nextDue);
                        continue;
                    }
                    const observation = await this.probe(monitor, this.clock());
                    recordObservation(this.store, { ...observation, revision: monitor.revision, target: monitor.target });
                    this.store.finishRun(monitor, runId, this.clock(), observation.outcome);
                }
                catch {
                    this.store.audit('scheduler', 'check.error', monitor.id, 'Check failed; lease will become eligible for recovery.');
                }
            }
            this.maintain();
            this.lastTick = this.clock();
            return due.length;
        }
        finally {
            this.busy = false;
        }
    }
    /** Hourly retention. A failure here must never stop monitoring. */
    private maintain(): void {
        const now = this.clock();
        if (now - this.lastPrune < 3_600_000)
            return;
        this.lastPrune = now;
        try {
            const removed = this.store.prune(now, this.retentionMs);
            const total = removed.observations + removed.signals + removed.runs + removed.outbox;
            if (total > 0)
                this.store.audit('retention', 'retention.pruned', 'system', `Removed ${removed.observations} unassigned observations, ${removed.signals} signal rows, ${removed.runs} check runs and ${removed.outbox} finished notifications older than ${Math.round(this.retentionMs / 86_400_000)} days. Incident evidence and audit are kept.`, now);
        }
        catch {
            this.store.audit('retention', 'retention.error', 'system', 'Retention pass failed; it will retry next hour.', now);
        }
    }
}
