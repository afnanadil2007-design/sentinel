export type Mode = 'sample' | 'configured';
export type Outcome = 'healthy' | 'failing' | 'unknown';
/** Who owns a monitor definition. Reconciliation and the UI only ever write what they own. */
export type Source = 'sample' | 'config' | 'ui';
export interface Monitor {
    id: string;
    name: string;
    kind: 'http' | 'tls' | 'heartbeat';
    target: string;
    enabled: boolean;
    intervalMs: number;
    timeoutMs: number;
    warnDays: number;
    mode: Mode;
    status: Outcome;
    pausedUntil: number;
    failureStreak: number;
    successStreak: number;
    lastChecked: number | null;
    revision: string;
    pendingFailureId?: string | null;
    source?: Source;
    /** Archived monitors keep history but are never scheduled and accept no heartbeats. */
    archived?: boolean;
    /** Operator pause: stops scheduling and deadline evaluation until resumed. */
    paused?: boolean;
    /** Heartbeat only: allowed lateness after the expected interval. */
    graceMs?: number;
    /** Heartbeat deadline basis: creation, resume or revision start. Never the client clock. */
    activatedAt?: number;
    lastSignalAt?: number | null;
    createdAt?: number;
    updatedAt?: number;
}
export interface Observation {
    id: string;
    monitorId: string;
    at: number;
    outcome: Outcome;
    message: string;
    latencyMs: number | null;
    statusCode: number | null;
    daysRemaining: number | null;
    source: string;
    mode: Mode;
    revision?: string | null;
    episodeId?: string | null;
    target?: string | null;
    provenance?: 'verified' | 'legacy-ambiguous';
}
export interface Incident {
    id: string;
    monitorId: string;
    title: string;
    severity: 'P1' | 'P2';
    state: 'open' | 'acknowledged' | 'resolved' | 'superseded' | 'removed';
    createdAt: number;
    updatedAt: number;
    mode: Mode;
    note: string | null;
    revision: string | null;
    monitorSnapshot: Monitor | null;
    triggeringIds: string[];
    provenance: 'verified' | 'legacy-ambiguous';
}
export type Action = 'incident.acknowledge' | 'monitor.pause';
export type ActionArgs = {
    incidentId: string;
    note: string;
} | {
    monitorId: string;
    minutes: number;
};
export interface Proposal {
    id: string;
    incidentId: string;
    action: Action;
    args: ActionArgs;
    rationale: string;
    uncertainty: string;
    evidenceIds: string[];
    createdAt: number;
    state: 'pending' | 'approved' | 'executed' | 'rejected' | 'invalidated';
    engine: 'deterministic';
    snapshot: EvidenceSnapshot | null;
    contextDigest: string | null;
    invalidationReason?: string;
}
export interface EvidenceSnapshot {
    version: 1;
    episodeId: string;
    revision: string;
    monitor: Monitor;
    observations: Observation[];
    triggeringIds: string[];
}
export const activeIncident = (incident: Pick<Incident, 'state'>): boolean => incident.state === 'open' || incident.state === 'acknowledged';
export interface AuditEntry {
    sequence: number;
    at: number;
    actor: string;
    kind: string;
    target: string;
    detail: string;
}
export interface Principal {
    id: string;
    role: 'operator' | 'viewer';
}
export type MonitorState = 'healthy' | 'failing' | 'overdue' | 'unknown' | 'pending' | 'stale' | 'paused' | 'archived';
export type HealthCell = 'healthy' | 'failing' | 'unknown' | 'none';
export interface MonitorSummary {
    id: string;
    name: string;
    kind: Monitor['kind'];
    target: string;
    source: Source;
    state: MonitorState;
    paused: boolean;
    intervalMs: number;
    graceMs: number | null;
    lastChecked: number | null;
    lastSignalAt: number | null;
    nextExpectedAt: number | null;
    lastLatencyMs: number | null;
    measured24h: number;
    uptime24h: number | null;
    strip: HealthCell[];
    activeIncidentId: string | null;
    hasCredential: boolean;
}
export interface Overview {
    mode: Mode;
    at: number;
    stripStart: number;
    bucketMs: number;
    counts: { enabled: number; healthy: number; failing: number; unknown: number; paused: number; archived: number };
    incidents: { active: number; pendingReviews: number };
    worker: { state: 'ok' | 'stale' | 'starting'; lastTick: number | null; startedAt: number };
    notifications: NotificationSummary;
    monitors: MonitorSummary[];
}
export interface NotificationSummary {
    channel: 'telegram';
    state: 'not-configured' | 'enabled' | 'disabled';
    pending: number;
    failed: number;
    lastSentAt: number | null;
}
export interface Workspace {
    mode: Mode;
    monitors: Monitor[];
    incidents: Incident[];
    proposals: Proposal[];
    killSwitch: boolean;
    scheduler: {
        enabled: boolean;
        lastTick: number | null;
    };
    session: Principal;
    at: number;
}
export interface IncidentDetail {
    incident: Incident;
    monitor: Monitor | null;
    observations: Observation[];
    unassignedObservations: Observation[];
    proposals: Proposal[];
    audit: AuditEntry[];
}
export class Fault extends Error {
    constructor(public status: number, message: string, public details?: unknown) { super(message); this.name = 'Fault'; }
}
export const id = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
