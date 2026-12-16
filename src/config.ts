import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { endEpisodes, newMonitor, ownerOf } from './lifecycle.js';
import { HEARTBEAT_LIMITS } from './heartbeat.js';
import { defaultEgress, semanticChange, validateTarget, type EgressPolicy } from './monitors.js';
import { object, string } from './schema.js';
import { Store } from './store.js';
import { id, type Monitor } from './types.js';
const SAFE_ID = /^[A-Za-z0-9_-]{1,60}$/;
/** Config files are trusted operator input: any port, but the same host, scheme and private-address rules. */
export function loadMonitors(path?: string, egress: EgressPolicy = defaultEgress()): Monitor[] {
    if (!path)
        return [];
    const policy: EgressPolicy = { allowedHosts: egress.allowedHosts, allowedPorts: 'any' };
    const config = object(JSON.parse(readFileSync(resolve(path), 'utf8')));
    if (!Array.isArray(config.monitors) || config.monitors.length > 20)
        throw new Error('Configure at most 20 monitors.');
    return config.monitors.map((raw, index) => {
        const data = object(raw);
        if (data.kind !== 'http' && data.kind !== 'tls' && data.kind !== 'heartbeat')
            throw new Error('Configured monitors support http, tls or heartbeat.');
        const key = string(data.id ?? String(index), 'Monitor ID', 60);
        if (data.kind === 'heartbeat') {
            if (!SAFE_ID.test(key))
                throw new Error('Heartbeat monitor IDs may contain only letters, digits, hyphen and underscore.');
            const interval = data.intervalMs;
            if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < HEARTBEAT_LIMITS.minIntervalMs || interval > HEARTBEAT_LIMITS.maxIntervalMs)
                throw new Error('Heartbeat intervals must be 30000–2678400000 ms.');
            const grace = data.graceMs ?? Math.max(HEARTBEAT_LIMITS.minGraceMs, Math.round(interval / 5));
            if (typeof grace !== 'number' || !Number.isInteger(grace) || grace < HEARTBEAT_LIMITS.minGraceMs || grace > HEARTBEAT_LIMITS.maxGraceMs)
                throw new Error('Heartbeat grace must be 10000–604800000 ms.');
            return newMonitor({ id: `configured-${key}`, name: string(data.name, 'Name', 100), kind: 'heartbeat', target: data.target === undefined ? `Heartbeat from ${string(data.name, 'Name', 100)}` : string(data.target, 'Description', 200), intervalMs: interval, graceMs: grace, source: 'config' });
        }
        let target: string;
        try {
            target = validateTarget(data.kind, data.target, policy);
        }
        catch (error) {
            throw new Error(error instanceof Error ? error.message : 'Invalid target.');
        }
        const intervalMs = data.intervalMs ?? 60000;
        if (typeof intervalMs !== 'number' || !Number.isInteger(intervalMs) || intervalMs < 10000 || intervalMs > 86400000)
            throw new Error('Monitor intervals must be 10000–86400000 ms.');
        const warnDays = data.kind === 'tls' ? data.warnDays : undefined;
        if (warnDays !== undefined && (typeof warnDays !== 'number' || !Number.isInteger(warnDays) || warnDays < 1 || warnDays > 90))
            throw new Error('Warning threshold (days) must be a whole number from 1 to 90.');
        return newMonitor({ id: `configured-${key}`, name: string(data.name, 'Name', 100), kind: data.kind, target, intervalMs, source: 'config', ...warnDays === undefined ? {} : { warnDays } });
    });
}
/**
 * Reconciliation owns only `source: config` monitors. UI-created and taken-over monitors are never changed,
 * disabled or duplicated by the file, and an absent file entry never disables them.
 */
export function reconcileMonitors(store: Store, configured: Monitor[], now = Date.now()): void {
    if (new Set(configured.map(m => m.id)).size !== configured.length)
        throw new Error('Monitor IDs must be unique.');
    store.transaction(() => {
        const ids = new Set(configured.map(m => m.id));
        for (const existing of store.monitorsByMode('configured')) {
            if (ownerOf(existing) === 'config' && !ids.has(existing.id) && existing.enabled) {
                store.putMonitor({ ...existing, enabled: false, pendingFailureId: null, failureStreak: 0, successStreak: 0 });
                endEpisodes(store, existing.id, 'removed', 'Monitor removed from configuration. This is not a recovery observation.', 'configuration', now);
            }
        }
        for (const definition of configured) {
            const existing = store.monitor(definition.id);
            if (existing && ownerOf(existing) !== 'config') {
                store.audit('configuration', 'config.skipped', existing.id, `Configuration entry ignored: this monitor is owned by the ${ownerOf(existing)}.`, now);
                continue;
            }
            const wanted: Monitor = { ...definition, source: 'config' };
            if (existing?.enabled && !semanticChange(existing, wanted)) {
                store.putMonitor({ ...existing, name: wanted.name, intervalMs: wanted.intervalMs, source: 'config' });
            }
            else {
                if (existing)
                    endEpisodes(store, existing.id, 'superseded', 'Monitor target or lifecycle changed. Previous evidence is historical; no service recovery is inferred.', 'configuration', now);
                const fresh = newMonitor({ ...wanted, revision: id('rev'), status: 'unknown', failureStreak: 0, successStreak: 0, pendingFailureId: null, lastChecked: null, lastSignalAt: null, pausedUntil: 0, activatedAt: now, ...existing?.paused ? { paused: true } : {} });
                store.putMonitor(fresh, fresh.kind === 'heartbeat' ? now + fresh.intervalMs + (fresh.graceMs ?? 0) + 1 : now);
            }
        }
    });
}
