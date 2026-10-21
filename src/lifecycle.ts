import { Store } from './store.js';
import { activeIncident, id, type Monitor, type Observation, type Incident } from './types.js';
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
        let incident = store.list<Incident>('incidents').find(i => i.monitorId === monitor.id && i.revision === monitor.revision && activeIncident(i));
        if (observation.revision !== monitor.revision || !monitor.enabled ||
            observation.provenance !== 'verified' || (monitor.lastChecked !== null && observation.at < monitor.lastChecked)) {
            store.observe(observation);
            store.audit('scheduler', 'observation.historical', monitor.id, 'Late, disabled or unassigned observation retained without changing current state.', observation.at);
            return undefined;
        }
        if (incident)
            observation.episodeId = incident.id;
        store.observe(observation);
        const previousFailure = monitor.pendingFailureId;
        monitor.lastChecked = observation.at;
        monitor.status = observation.outcome;
        monitor.failureStreak = observation.outcome === 'failing' ? monitor.failureStreak + 1 : 0;
        monitor.successStreak = observation.outcome === 'healthy' ? monitor.successStreak + 1 : 0;
        monitor.pendingFailureId = observation.outcome === 'failing' ? observation.id : null;
        store.putMonitor(monitor);
        if (observation.outcome === 'failing' && monitor.failureStreak >= 2 && !incident) {
            if (!previousFailure)
                throw new Error('Missing triggering failure');
            incident = {
                id: id('inc'), monitorId: monitor.id, revision: monitor.revision,
                monitorSnapshot: { ...monitor }, triggeringIds: [previousFailure, observation.id], provenance: 'verified',
                title: `${monitor.name}: ${monitor.kind === 'tls' ? 'certificate needs attention' : monitor.kind === 'heartbeat' ? 'heartbeat overdue' : 'service check failed'}`,
                severity: monitor.kind === 'http' ? 'P1' : 'P2', state: 'open',
                createdAt: observation.at, updatedAt: observation.at, mode: monitor.mode, note: null,
            };
            store.putIncident(incident);
            store.assignEpisode(previousFailure, incident);
            store.assignEpisode(observation.id, incident);
            store.audit('scheduler', 'incident.opened', incident.id, observation.message, observation.at);
        }
        if (incident && observation.outcome === 'healthy' && monitor.successStreak >= 2) {
            incident.state = 'resolved';
            incident.updatedAt = observation.at;
            incident.note = 'Resolved after two consecutive healthy observations.';
            store.putIncident(incident);
            store.invalidateProposals(incident.id, 'Incident recovered after two healthy observations.', observation.at);
            store.audit('scheduler', 'incident.resolved', incident.id, incident.note, observation.at);
        }
        return incident;
    });
}
export function newMonitor(overrides: Partial<Monitor> & Pick<Monitor, 'id' | 'name' | 'kind' | 'target'>): Monitor {
    return {
        enabled: true, intervalMs: 60000, timeoutMs: 5000, warnDays: 14, mode: 'configured',
        status: 'unknown', pausedUntil: 0, failureStreak: 0, successStreak: 0, lastChecked: null,
        revision: id('rev'), pendingFailureId: null, ...overrides,
    };
}
