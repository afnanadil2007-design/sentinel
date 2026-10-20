import { Store } from './store.js';
import { id, type Monitor, type Observation, type Incident } from './types.js';
export function recordObservation(store: Store, observation: Observation): Incident | undefined {
  return store.transaction(() => {
    const monitor = store.monitor(observation.monitorId);
    if (!monitor) throw new Error('Observation references an unknown monitor');
    store.observe(observation);
    monitor.lastChecked = observation.at;
    monitor.status = observation.outcome;
    monitor.failureStreak = observation.outcome === 'failing' ? monitor.failureStreak + 1 : 0;
    monitor.successStreak = observation.outcome === 'healthy' ? monitor.successStreak + 1 : 0;
    store.putMonitor(monitor);
    let incident = store.list<Incident>('incidents').find(i => i.monitorId === monitor.id && i.state !== 'resolved');
    if (observation.outcome === 'failing' && monitor.failureStreak >= 2 && !incident) {
      incident = { id: id('inc'), monitorId: monitor.id, title: `${monitor.name}: ${monitor.kind === 'tls' ? 'certificate needs attention' : monitor.kind === 'heartbeat' ? 'heartbeat overdue' : 'service check failed'}`, severity: monitor.kind === 'http' ? 'P1' : 'P2', state: 'open', createdAt: observation.at, updatedAt: observation.at, mode: monitor.mode, note: null };
      store.putIncident(incident);
      store.audit('scheduler', 'incident.opened', incident.id, observation.message, observation.at);
    }
    if (incident && observation.outcome === 'healthy' && monitor.successStreak >= 2) {
      incident.state = 'resolved'; incident.updatedAt = observation.at;
      incident.note = 'Resolved after two consecutive healthy observations.';
      store.putIncident(incident);
      store.audit('scheduler', 'incident.resolved', incident.id, incident.note, observation.at);
    }
    return incident;
  });
}
export function newMonitor(overrides: Partial<Monitor> & Pick<Monitor, 'id' | 'name' | 'kind' | 'target'>): Monitor {
  return { enabled: true, intervalMs: 60_000, timeoutMs: 5_000, warnDays: 14, mode: 'configured', status: 'unknown', pausedUntil: 0, failureStreak: 0, successStreak: 0, lastChecked: null, ...overrides };
}
