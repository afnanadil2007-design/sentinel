import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Store } from './store.js';
import { recordObservation } from './lifecycle.js';
import { Fault, id, type Monitor } from './types.js';

export const HEARTBEAT_LIMITS = Object.freeze({
    minIntervalMs: 30_000, maxIntervalMs: 31 * 86_400_000,
    minGraceMs: 10_000, maxGraceMs: 7 * 86_400_000,
    reevaluateMinMs: 30_000, reevaluateMaxMs: 300_000, clockSkewMs: 5_000,
});
export type HeartbeatState = 'pending' | 'healthy' | 'overdue' | 'anomaly';
export interface HeartbeatStatus { state: HeartbeatState; anchor: number; deadline: number; signalSinceActivation: boolean }
const RUN_ID = /^[A-Za-z0-9._:-]{1,64}$/;
export const validRunId = (value: unknown): value is string => typeof value === 'string' && RUN_ID.test(value);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const DUMMY = digest('sentinel-no-such-credential');
/**
 * The deadline is derived from server-owned timestamps only: the later of the last accepted signal and the
 * activation time (creation, resume or revision start), plus interval and grace. A deadline passes only when
 * `now` is strictly greater, so a signal landing exactly on the boundary is on time.
 */
export function heartbeatStatus(monitor: Monitor, now: number): HeartbeatStatus {
    const activated = monitor.activatedAt ?? monitor.createdAt ?? 0;
    const last = monitor.lastSignalAt ?? null;
    const anchor = Math.max(last ?? 0, activated);
    const deadline = anchor + monitor.intervalMs + (monitor.graceMs ?? 0);
    const signalSinceActivation = last !== null && last >= activated;
    if (anchor > now + HEARTBEAT_LIMITS.clockSkewMs)
        return { state: 'anomaly', anchor, deadline, signalSinceActivation };
    if (now > deadline)
        return { state: 'overdue', anchor, deadline, signalSinceActivation };
    return { state: signalSinceActivation ? 'healthy' : 'pending', anchor, deadline, signalSinceActivation };
}
export const reevaluateAfter = (monitor: Monitor) => Math.min(HEARTBEAT_LIMITS.reevaluateMaxMs, Math.max(HEARTBEAT_LIMITS.reevaluateMinMs, monitor.intervalMs));
const iso = (at: number) => new Date(at).toISOString().slice(0, 19) + 'Z';
const span = (ms: number) => ms % 86_400_000 === 0 ? `${ms / 86_400_000} d` : ms % 3_600_000 === 0 ? `${ms / 3_600_000} h` : ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`;
export function issueCredential(store: Store, monitorId: string, actor: string, now = Date.now()): string {
    return store.transaction(() => {
        const monitor = store.monitor(monitorId);
        if (!monitor || monitor.kind !== 'heartbeat' || monitor.archived || monitor.mode !== 'configured')
            throw new Fault(404, 'Heartbeat monitor not found.');
        const token = `shb_${randomBytes(32).toString('base64url')}`;
        const exists = store.db.prepare('SELECT 1 FROM heartbeat_credentials WHERE monitor_id=?').get(monitorId);
        // One statement replaces the digest, so the previous credential stops working atomically with the new one.
        store.db.prepare(`INSERT INTO heartbeat_credentials(monitor_id,digest,created_at,rotated_at) VALUES(?,?,?,NULL)
            ON CONFLICT(monitor_id) DO UPDATE SET digest=excluded.digest, rotated_at=?`).run(monitorId, digest(token), now, now);
        store.audit(actor, exists ? 'heartbeat.credential.rotated' : 'heartbeat.credential.issued', monitorId, 'Per-monitor heartbeat credential changed. The value is shown once and is never stored or logged.', now);
        return token;
    });
}
export function revokeCredential(store: Store, monitorId: string, actor: string, now = Date.now()): boolean {
    return store.transaction(() => {
        const removed = Number(store.db.prepare('DELETE FROM heartbeat_credentials WHERE monitor_id=?').run(monitorId).changes) === 1;
        if (removed)
            store.audit(actor, 'heartbeat.credential.revoked', monitorId, 'Heartbeat credential revoked. Signals are rejected until a new one is issued.', now);
        return removed;
    });
}
export function credentialInfo(store: Store, monitorId: string): { exists: boolean; createdAt: number | null; rotatedAt: number | null } {
    const row = store.db.prepare('SELECT created_at, rotated_at FROM heartbeat_credentials WHERE monitor_id=?').get(monitorId) as { created_at: number; rotated_at: number | null } | undefined;
    return { exists: !!row, createdAt: row ? Number(row.created_at) : null, rotatedAt: row?.rotated_at == null ? null : Number(row.rotated_at) };
}
export function verifyCredential(store: Store, monitorId: string, token: string): boolean {
    const row = store.db.prepare('SELECT digest FROM heartbeat_credentials WHERE monitor_id=?').get(monitorId) as { digest: string } | undefined;
    const expected = Buffer.from(row?.digest ?? DUMMY), given = Buffer.from(digest(token));
    return timingSafeEqual(expected, given) && !!row;
}
export interface SignalResult { duplicate: boolean; recovered: boolean; nextDeadline: number; receivedAt: number }
/** Authenticated signal ingestion. Rejection reasons for unknown, archived and wrong-credential cases are identical. */
export function acceptHeartbeat(store: Store, monitorId: string, token: string, runId: string | null, now: number): SignalResult {
    if (!verifyCredential(store, monitorId, token))
        throw new Fault(401, 'Heartbeat rejected.');
    return store.transaction(() => {
        const monitor = store.monitor(monitorId);
        if (!monitor || monitor.kind !== 'heartbeat' || monitor.archived || !monitor.enabled || monitor.mode !== 'configured')
            throw new Fault(401, 'Heartbeat rejected.');
        if (monitor.paused)
            throw new Fault(409, 'This monitor is paused. Resume it before sending signals.');
        const deadline = (at: number) => at + monitor.intervalMs + (monitor.graceMs ?? 0);
        if (runId !== null && store.db.prepare('SELECT 1 FROM heartbeat_signals WHERE monitor_id=? AND revision=? AND run_id=?').get(monitorId, monitor.revision, runId))
            return { duplicate: true, recovered: false, nextDeadline: deadline(Math.max(monitor.lastSignalAt ?? 0, monitor.activatedAt ?? 0)), receivedAt: now };
        const wasActive = !!store.activeIncidentFor(monitorId);
        // A clock stepped backwards must never rewind the last signal or pull the deadline earlier.
        // The observation is stamped no earlier than the last check, or the lifecycle would file it as historical.
        const effective = Math.max(now, monitor.lastSignalAt ?? 0);
        store.db.prepare('INSERT INTO heartbeat_signals(id,monitor_id,revision,run_id,received_at) VALUES(?,?,?,?,?)').run(id('sig'), monitorId, monitor.revision, runId, now);
        store.putMonitor({ ...monitor, lastSignalAt: effective });
        recordObservation(store, {
            id: id('obs'), monitorId, at: Math.max(now, monitor.lastChecked ?? 0), outcome: 'healthy', message: runId ? `Heartbeat received (run ${runId}).` : 'Heartbeat received.',
            latencyMs: null, statusCode: null, daysRemaining: null, source: 'heartbeat signal', mode: 'configured',
            revision: monitor.revision, target: monitor.target,
        });
        store.reschedule(monitorId, deadline(effective) + 1);
        return { duplicate: false, recovered: wasActive && !store.activeIncidentFor(monitorId), nextDeadline: deadline(effective), receivedAt: now };
    });
}
/** Scheduler side: no network. Compares server time with the stored deadline and records at most one observation. */
export function evaluateHeartbeat(store: Store, claimed: Monitor, now: number): { nextDue: number; outcome: string } {
    return store.transaction(() => {
        const monitor = store.monitor(claimed.id);
        if (!monitor || monitor.revision !== claimed.revision || monitor.archived || !monitor.enabled || monitor.paused)
            return { nextDue: now + 60_000, outcome: 'skipped' };
        const status = heartbeatStatus(monitor, now);
        const base = { id: id('obs'), monitorId: monitor.id, at: now, latencyMs: null, statusCode: null, daysRemaining: null, mode: 'configured' as const, revision: monitor.revision, target: monitor.target };
        if (status.state === 'anomaly') {
            recordObservation(store, { ...base, outcome: 'unknown', source: 'heartbeat deadline check', message: 'The system clock is earlier than the last recorded signal. The deadline cannot be judged, so no health is claimed.' });
            return { nextDue: now + 60_000, outcome: 'unknown' };
        }
        if (status.state === 'overdue') {
            const first = status.signalSinceActivation ? 'The last signal arrived ' + iso(status.anchor) + '.' : 'No signal has arrived since monitoring started.';
            recordObservation(store, {
                ...base, outcome: 'failing', source: 'heartbeat deadline check',
                message: `Expected heartbeat was not received by ${iso(status.deadline)} (every ${span(monitor.intervalMs)} plus ${span(monitor.graceMs ?? 0)} grace). ${first} A missing signal is evidence that it did not arrive, not proof the job failed.`,
            });
            return { nextDue: now + reevaluateAfter(monitor), outcome: 'failing' };
        }
        return { nextDue: status.deadline + 1, outcome: status.state };
    });
}
