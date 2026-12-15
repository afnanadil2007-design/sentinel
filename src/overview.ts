import { Store } from './store.js';
import { heartbeatStatus } from './heartbeat.js';
import { credentialInfo } from './heartbeat.js';
import { ownerOf } from './lifecycle.js';
import { notificationSummary } from './notify.js';
import type { HealthCell, Mode, Monitor, MonitorState, MonitorSummary, Overview } from './types.js';

export const BUCKET_MS = 3_600_000;
export const BUCKETS = 24;
export const WORKER_STALE_MS = 60_000;
/**
 * One state per monitor, evaluated in this order so the dashboard categories never overlap:
 * archived/disabled, paused, then failing or overdue, stale, never checked, healthy.
 * Sample fixtures never refresh, so they are never called stale.
 */
export function monitorState(monitor: Monitor, now: number): MonitorState {
    if (monitor.archived || !monitor.enabled)
        return 'archived';
    if (monitor.paused || monitor.pausedUntil > now)
        return 'paused';
    if (monitor.mode === 'configured' && monitor.kind === 'heartbeat') {
        const status = heartbeatStatus(monitor, now);
        return status.state === 'anomaly' ? 'unknown' : status.state === 'overdue' ? 'overdue' : status.state === 'pending' ? 'pending' : 'healthy';
    }
    if (monitor.status === 'failing')
        return 'failing';
    if (monitor.lastChecked === null)
        return monitor.status === 'healthy' ? 'healthy' : 'pending';
    if (monitor.mode === 'configured' && now - monitor.lastChecked > 3 * monitor.intervalMs + monitor.timeoutMs + 30_000)
        return 'stale';
    return monitor.status === 'healthy' ? 'healthy' : 'unknown';
}
const category = (state: MonitorState): 'healthy' | 'failing' | 'unknown' | 'paused' | 'archived' =>
    state === 'healthy' ? 'healthy' : state === 'failing' || state === 'overdue' ? 'failing' : state === 'paused' ? 'paused' : state === 'archived' ? 'archived' : 'unknown';
export interface OverviewContext { lastTick: number | null; startedAt: number; telegramConfigured: boolean }
export function buildOverview(store: Store, mode: Mode, now: number, ctx: OverviewContext): Overview {
    const monitors = store.monitorsByMode(mode);
    const shown = monitors.filter(m => !m.archived);
    const stripStart = Math.floor(now / BUCKET_MS) * BUCKET_MS - (BUCKETS - 1) * BUCKET_MS;
    const buckets = new Map<string, { cells: HealthCell[]; healthy: number; failing: number }>();
    for (const m of shown)
        buckets.set(m.id, { cells: Array<HealthCell>(BUCKETS).fill('none'), healthy: 0, failing: 0 });
    const rank: Record<HealthCell, number> = { none: 0, healthy: 1, unknown: 2, failing: 3 };
    for (const row of store.outcomeBuckets(shown, stripStart, BUCKET_MS)) {
        const entry = buckets.get(row.monitorId);
        const outcome = row.outcome as HealthCell;
        if (!entry || row.bucket < 0 || row.bucket >= BUCKETS || !(outcome in rank))
            continue;
        if (rank[outcome] > rank[entry.cells[row.bucket]!])
            entry.cells[row.bucket] = outcome;
        if (outcome === 'healthy')
            entry.healthy += row.n;
        if (outcome === 'failing')
            entry.failing += row.n;
    }
    const incidents = store.workspaceIncidents(mode, 0);
    const activeBy = new Map(incidents.map(i => [i.monitorId, i.id]));
    const counts = { enabled: 0, healthy: 0, failing: 0, unknown: 0, paused: 0, archived: monitors.length - shown.length };
    const summaries: MonitorSummary[] = shown.map(m => {
        const state = monitorState(m, now);
        const bucket = buckets.get(m.id)!;
        const group = category(state);
        if (group === 'archived')
            counts.archived++;
        else {
            counts.enabled++;
            counts[group]++;
        }
        const heartbeat = m.mode === 'configured' && m.kind === 'heartbeat' ? heartbeatStatus(m, now) : null;
        const measured = bucket.healthy + bucket.failing;
        return {
            id: m.id, name: m.name, kind: m.kind, target: m.target, source: ownerOf(m), state,
            paused: !!m.paused || m.pausedUntil > now, intervalMs: m.intervalMs, graceMs: m.kind === 'heartbeat' ? m.graceMs ?? null : null,
            lastChecked: m.lastChecked, lastSignalAt: m.lastSignalAt ?? null,
            nextExpectedAt: group === 'paused' || group === 'archived' ? null : heartbeat ? heartbeat.deadline : m.lastChecked ? m.lastChecked + m.intervalMs : null,
            lastLatencyMs: store.lastLatency(m.id), measured24h: measured,
            uptime24h: mode === 'sample' || measured === 0 ? null : Math.round(bucket.healthy / measured * 1000) / 10,
            strip: bucket.cells, activeIncidentId: activeBy.get(m.id) ?? null,
            hasCredential: m.kind === 'heartbeat' && mode === 'configured' ? credentialInfo(store, m.id).exists : false,
        };
    });
    const activeIds = new Set(incidents.map(i => i.id));
    const pendingReviews = store.proposalsForIncidents([...activeIds]).filter(p => p.state === 'pending').length;
    const worker = ctx.lastTick === null
        ? { state: now - ctx.startedAt < 15_000 ? 'starting' as const : 'stale' as const, lastTick: null }
        : { state: now - ctx.lastTick > WORKER_STALE_MS ? 'stale' as const : 'ok' as const, lastTick: ctx.lastTick };
    return {
        mode, at: now, stripStart, bucketMs: BUCKET_MS, counts,
        incidents: { active: incidents.length, pendingReviews },
        worker: { ...worker, startedAt: ctx.startedAt },
        notifications: notificationSummary(store, ctx.telegramConfigured), monitors: summaries,
    };
}
