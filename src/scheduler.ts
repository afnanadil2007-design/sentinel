import { Store } from './store.js';
import { checkMonitor } from './network.js';
import { recordObservation } from './lifecycle.js';
export class Scheduler {
    lastTick: number | null = null;
    private busy = false;
    constructor(private store: Store, private probe = checkMonitor, private clock = Date.now) { }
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
                    const observation = await this.probe(monitor, this.clock());
                    recordObservation(this.store, { ...observation, revision: monitor.revision, target: monitor.target });
                    this.store.finishRun(monitor, runId, this.clock(), observation.outcome);
                }
                catch {
                    this.store.audit('scheduler', 'check.error', monitor.id, 'Check failed; lease will become eligible for recovery.');
                }
            }
            this.lastTick = this.clock();
            return due.length;
        }
        finally {
            this.busy = false;
        }
    }
}
