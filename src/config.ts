import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newMonitor } from './lifecycle.js';
import { object, string } from './schema.js';
import { targetUrl, isPrivateAddress } from './network.js';
import { Store } from './store.js';
import { activeIncident, id, type Incident, type Monitor } from './types.js';
export function loadMonitors(path?: string): Monitor[] {
    if (!path)
        return [];
    const config = object(JSON.parse(readFileSync(resolve(path), 'utf8')));
    if (!Array.isArray(config.monitors) || config.monitors.length > 20)
        throw new Error('Configure at most 20 monitors.');
    return config.monitors.map((raw, index) => {
        const data = object(raw);
        if (data.kind !== 'http' && data.kind !== 'tls')
            throw new Error('Configured monitors support http or tls.');
        const target = string(data.target, 'Target', 1000);
        const url = targetUrl(target, data.kind);
        const host = url.hostname.replace(/^\[|\]$/g, '');
        if (isPrivateAddress(host) && /^[\da-fA-F:.]+$/.test(host) || /^(localhost|.*\.(local|internal|localhost))$/i.test(host))
            throw new Error('Private monitor targets are refused.');
        const intervalMs = data.intervalMs ?? 60000;
        if (typeof intervalMs !== 'number' || !Number.isInteger(intervalMs) || intervalMs < 10000 || intervalMs > 86400000)
            throw new Error('Monitor intervals must be 10000–86400000 ms.');
        return newMonitor({ id: `configured-${string(data.id ?? String(index), 'Monitor ID', 60)}`, name: string(data.name, 'Name', 100), kind: data.kind, target, intervalMs });
    });
}
export function reconcileMonitors(store: Store, configured: Monitor[]): void {
    if (new Set(configured.map(m => m.id)).size !== configured.length)
        throw new Error('Monitor IDs must be unique.');
    store.transaction(() => {
        const endEpisodes = (monitorId: string, state: 'removed' | 'superseded', reason: string) => {
            for (const incident of store.list<Incident>('incidents').filter(i => i.monitorId === monitorId && activeIncident(i))) {
                incident.state = state;
                incident.note = reason;
                incident.updatedAt = Date.now();
                store.putIncident(incident);
                store.invalidateProposals(incident.id, reason);
                store.audit('configuration', `incident.${state}`, incident.id, reason);
            }
        };
        const ids = new Set(configured.map(m => m.id));
        for (const existing of store.list<Monitor>('monitors')) {
            if (existing.mode === 'configured' && !ids.has(existing.id) && existing.enabled) {
                store.putMonitor({ ...existing, enabled: false, pendingFailureId: null, failureStreak: 0, successStreak: 0 });
                endEpisodes(existing.id, 'removed', 'Monitor removed from configuration. This is not a recovery observation.');
            }
        }
        for (const definition of configured) {
            const existing = store.monitor(definition.id);
            if (existing?.enabled && existing.target === definition.target && existing.kind === definition.kind) {
                store.putMonitor({ ...definition, revision: existing.revision, status: existing.status,
                    failureStreak: existing.failureStreak, successStreak: existing.successStreak,
                    pendingFailureId: existing.pendingFailureId ?? null,
                    lastChecked: existing.lastChecked, pausedUntil: existing.pausedUntil });
            }
            else {
                if (existing)
                    endEpisodes(existing.id, 'superseded', 'Monitor target or lifecycle changed. Previous evidence is historical; no service recovery is inferred.');
                store.putMonitor(newMonitor({ ...definition, revision: id('rev'), status: 'unknown',
                    failureStreak: 0, successStreak: 0, pendingFailureId: null, lastChecked: null, pausedUntil: 0 }));
            }
        }
    });
}
