import { Store } from './store.js';
import { enqueueIncidentEvent } from './notify.js';
import { activeIncident, id, type Incident, type Monitor, type Observation, type Source } from './types.js';

export const ownerOf = (monitor: Pick<Monitor, 'source' | 'mode'>): Source => monitor.source ?? (monitor.mode === 'sample' ? 'sample' : 'config');
/**
 * Consecutive observations needed to open or resolve an episode. HTTP and TLS keep their two-observation
 * rule. A heartbeat observation is already the outcome of a full interval plus grace window, so one missed
 * window opens and one valid signal resolves.
 */
export const thresholds = (kind: Monitor['kind']) => kind === 'heartbeat' ? { open: 1, close: 1 } : { open: 2, close: 2 };
export function endEpisodes(store: Store, monitorId: string, state: 'removed' | 'superseded', reason: string, actor = 'configuration', now = Date.now()): string[] {
    const ended: string[] = [];
    const incident = store.activeIncidentFor(monitorId);
    if (incident && activeIncident(incident)) {
        incident.state = state;
        incident.note = reason;
        incident.updatedAt = now;
        store.putIncident(incident);
        store.invalidateProposals(incident.id, reason, now);
        store.audit(actor, `incident.${state}`, incident.id, reason, now);
        ended.push(incident.id);
    }
    return ended;
}
export function recordObservation(store: Store, input: Observation): Incident | undefined {
    return store.transaction(() => {
        const monitor = store.monitor(input.monitorId);
        if (!monitor)
            throw new Error('Observation references an unknown monitor');
        // Probe callers carry the revision captured before I/O; old in-flight results stay historical.
        const observation: Observation = {
            ...input,
            revision: input.revision === undefined ? monitor.revision : input.revision,
            target: input.target === undefined ? monitor.target : input.target,
            episodeId: null,
            provenance: input.provenance ?? 'verified',
        };
        const found = store.activeIncidentFor(monitor.id);
        let incident = found && found.revision === monitor.revision && activeIncident(found) ? found : undefined;
        if (observation.revision !== monitor.revision || !monitor.enabled || monitor.archived || monitor.paused ||
            observation.provenance !== 'verified' || (monitor.lastChecked !== null && observation.at < monitor.lastChecked)) {
            store.observe(observation);
            store.audit('scheduler', 'observation.historical', monitor.id, 'Late, disabled or unassigned observation retained without changing current state.', observation.at);
            return undefined;
        }
        if (incident)
            observation.episodeId = incident.id;
        store.observe(observation);
        const need = thresholds(monitor.kind);
        const previousFailure = monitor.pendingFailureId;
        monitor.lastChecked = observation.at;
        monitor.status = observation.outcome;
        monitor.failureStreak = observation.outcome === 'failing' ? monitor.failureStreak + 1 : 0;
        monitor.successStreak = observation.outcome === 'healthy' ? monitor.successStreak + 1 : 0;
        monitor.pendingFailureId = observation.outcome === 'failing' ? observation.id : null;
        store.putMonitor(monitor);
        if (observation.outcome === 'failing' && monitor.failureStreak >= need.open && !incident) {
            const triggeringIds = need.open === 1 ? [observation.id] : [previousFailure ?? '', observation.id];
            if (triggeringIds.some(key => !key))
                throw new Error('Missing triggering failure');
            incident = {
                id: id('inc'), monitorId: monitor.id, revision: monitor.revision,
                monitorSnapshot: { ...monitor }, triggeringIds, provenance: 'verified',
                title: `${monitor.name}: ${monitor.kind === 'tls' ? 'certificate needs attention' : monitor.kind === 'heartbeat' ? 'heartbeat overdue' : 'service check failed'}`,
                severity: monitor.kind === 'http' ? 'P1' : 'P2', state: 'open',
                createdAt: observation.at, updatedAt: observation.at, mode: monitor.mode, note: null,
            };
            store.putIncident(incident);
            for (const key of triggeringIds)
                store.assignEpisode(key, incident);
            store.audit('scheduler', 'incident.opened', incident.id, observation.message, observation.at);
            enqueueIncidentEvent(store, 'incident.opened', incident, monitor, observation);
        }
        if (incident && observation.outcome === 'healthy' && monitor.successStreak >= need.close) {
            incident.state = 'resolved';
            incident.updatedAt = observation.at;
            incident.note = need.close === 1 ? 'Resolved after a valid heartbeat arrived.' : 'Resolved after two consecutive healthy observations.';
            store.putIncident(incident);
            store.invalidateProposals(incident.id, need.close === 1 ? 'Incident recovered after a valid heartbeat.' : 'Incident recovered after two healthy observations.', observation.at);
            store.audit('scheduler', 'incident.resolved', incident.id, incident.note, observation.at);
            enqueueIncidentEvent(store, 'incident.resolved', incident, monitor, observation);
        }
        return incident;
    });
}
export function newMonitor(overrides: Partial<Monitor> & Pick<Monitor, 'id' | 'name' | 'kind' | 'target'>): Monitor {
    const now = Date.now();
    return {
        enabled: true, intervalMs: 60000, timeoutMs: 5000, warnDays: 14, mode: 'configured',
        status: 'unknown', pausedUntil: 0, failureStreak: 0, successStreak: 0, lastChecked: null,
        revision: id('rev'), pendingFailureId: null, createdAt: now, updatedAt: now, activatedAt: now, ...overrides,
    };
}
