import { canonical } from './schema.js';
import { Store } from './store.js';
import { Fault, type EvidenceSnapshot, type Incident, type Proposal } from './types.js';
import { evidenceReadiness } from './freshness.js';
export function freezeEvidence(store: Store, incident: Incident): EvidenceSnapshot {
    if (!incident.revision || !incident.monitorSnapshot || incident.provenance !== 'verified') {
        throw new Fault(409, 'Evidence ownership is ambiguous; collect a verified incident episode.');
    }
    const all = store.incidentObservations(incident);
    // Bound snapshot size without dropping the two observations that opened the episode.
    const selected = [...all.slice(0, 40)];
    for (const key of incident.triggeringIds) {
        const trigger = all.find(o => o.id === key);
        if (!trigger)
            throw new Fault(409, 'Triggering evidence is missing from this episode.');
        if (!selected.some(o => o.id === key))
            selected.push(trigger);
    }
    return {
        version: 1, episodeId: incident.id, revision: incident.revision,
        monitor: incident.monitorSnapshot, observations: selected, triggeringIds: [...incident.triggeringIds],
    };
}
export function validateEvidence(store: Store, proposal: Proposal, incident: Incident, now: number): void {
    const snapshot = proposal.snapshot;
    if (!snapshot || snapshot.version !== 1 || snapshot.episodeId !== incident.id ||
        snapshot.revision !== incident.revision || incident.provenance !== 'verified' ||
        canonical(snapshot.monitor) !== canonical(incident.monitorSnapshot) ||
        canonical(snapshot.triggeringIds) !== canonical(incident.triggeringIds)) {
        throw new Fault(409, 'Reviewed evidence context does not match this incident episode and target revision.');
    }
    const ids = snapshot.observations.map(o => o.id);
    if (!ids.length || new Set(ids).size !== ids.length || canonical(ids) !== canonical(proposal.evidenceIds) ||
        !incident.triggeringIds.every(key => ids.includes(key))) {
        throw new Fault(409, 'Reviewed evidence IDs or triggering observations do not match the snapshot.');
    }
    for (const observation of snapshot.observations) {
        if (observation.monitorId !== incident.monitorId || observation.revision !== incident.revision ||
            observation.episodeId !== incident.id || observation.target !== snapshot.monitor.target ||
            observation.provenance !== 'verified' || canonical(store.observation(observation.id)) !== canonical(observation)) {
            throw new Fault(409, 'Reviewed evidence was changed or belongs to a different episode or target revision.');
        }
    }
    const monitor = store.monitor(incident.monitorId);
    if (!monitor?.enabled || monitor.revision !== incident.revision)
        throw new Fault(409, 'Monitor target is no longer current.');
    for (const observations of [snapshot.observations, store.incidentObservations(incident)]) {
        const readiness = evidenceReadiness(observations, monitor, proposal.action, now);
        if (!readiness.ready)
            throw new Fault(409, readiness.reason);
    }
}
