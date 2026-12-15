import { isIP } from 'node:net';
import { Store } from './store.js';
import { endEpisodes, newMonitor, ownerOf } from './lifecycle.js';
import { HEARTBEAT_LIMITS, issueCredential, revokeCredential } from './heartbeat.js';
import { checkMonitor, isPrivateAddress, targetUrl } from './network.js';
import { Fault, id, type Monitor, type Observation } from './types.js';

export const MAX_LIVE_MONITORS = 50;
export const HTTP_INTERVAL = Object.freeze({ min: 10_000, max: 86_400_000 });
export const DEFAULT_PORTS: readonly number[] = Object.freeze([80, 443, 8080, 8443]);
/** Where a monitor may point. Set per deployment; the per-probe DNS and address checks still run on every check. */
export interface EgressPolicy { allowedHosts: string[] | null; allowedPorts: ReadonlySet<number> | 'any' }
export const defaultEgress = (): EgressPolicy => ({ allowedHosts: null, allowedPorts: new Set(DEFAULT_PORTS) });
const LOCAL_NAME = /^(localhost|.*\.(local|internal|localhost|home\.arpa))$/i;
const matchHost = (host: string, rule: string) => rule.startsWith('*.') ? host.endsWith(rule.slice(1)) && host.length > rule.length - 1 : host === rule;
export function validateTarget(kind: 'http' | 'tls', raw: unknown, policy: EgressPolicy): string {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 500)
        throw new Fault(400, 'Target must be nonempty text, at most 500 characters.');
    const text = raw.trim();
    let url: URL;
    try {
        url = targetUrl(text, kind);
    }
    catch {
        throw new Fault(400, kind === 'tls' ? 'TLS targets must be https:// URLs or host names without credentials.' : 'Target must be a credential-free http:// or https:// URL without a fragment.');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (LOCAL_NAME.test(host) || (isIP(host) !== 0 && isPrivateAddress(host)))
        throw new Fault(400, 'Private, loopback, link-local and internal targets are refused.');
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    if (policy.allowedPorts !== 'any' && !policy.allowedPorts.has(port))
        throw new Fault(400, `Port ${port} is not allowed. Allowed ports: ${[...policy.allowedPorts].sort((a, b) => a - b).join(', ')}.`);
    if (policy.allowedHosts && !policy.allowedHosts.some(rule => matchHost(host, rule)))
        throw new Fault(400, 'This host is not on the deployment allow-list (SENTINEL_ALLOWED_HOSTS).');
    return text;
}
/**
 * Re-applies the deployment egress policy on every check. Tightening SENTINEL_ALLOWED_HOSTS or
 * SENTINEL_ALLOWED_PORTS therefore also stops monitors that were stored under a looser policy.
 * Config-file monitors keep any port (the operator controls that file) but still honour the host list.
 * A refused target is recorded as unknown: no request is sent and it never counts as healthy.
 */
export function guardedProbe(policy: EgressPolicy, probe: typeof checkMonitor = checkMonitor): typeof checkMonitor {
    return async (monitor: Monitor, now?: number): Promise<Observation> => {
        if (monitor.mode === 'configured' && monitor.kind !== 'heartbeat') {
            const effective: EgressPolicy = monitor.source === 'config' ? { ...policy, allowedPorts: 'any' } : policy;
            try {
                validateTarget(monitor.kind, monitor.target, effective);
            }
            catch {
                return {
                    id: id('obs'), monitorId: monitor.id, revision: monitor.revision, target: monitor.target, at: now ?? Date.now(), outcome: 'unknown',
                    message: 'This target is not permitted by the current egress policy. No request was sent.', latencyMs: null, statusCode: null, daysRemaining: null,
                    source: monitor.target, mode: monitor.mode,
                };
            }
        }
        return probe(monitor, now);
    };
}
function allowKeys(data: Record<string, unknown>, allowed: string[]): void {
    const extra = Object.keys(data).filter(key => !allowed.includes(key));
    if (extra.length)
        throw new Fault(400, `Unexpected field: ${extra.slice(0, 3).join(', ')}.`);
}
function text(value: unknown, label: string, max: number): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value))
        throw new Fault(400, `${label} must be plain text, 1 to ${max} characters.`);
    return value.trim();
}
function integer(value: unknown, label: string, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
        throw new Fault(400, `${label} must be a whole number from ${min} to ${max}.`);
    return value;
}
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'monitor';
const defaultGrace = (intervalMs: number) => Math.min(HEARTBEAT_LIMITS.maxGraceMs, Math.max(HEARTBEAT_LIMITS.minGraceMs, Math.round(intervalMs / 5)));
const firstDeadline = (m: Monitor) => (m.activatedAt ?? Date.now()) + m.intervalMs + (m.graceMs ?? 0) + 1;
export interface Context { actor: string; now: number; egress: EgressPolicy }
/** Fields that change what a check means. Editing one starts a new target revision. */
export function semanticChange(before: Monitor, after: Monitor): boolean {
    return before.kind !== after.kind || (before.kind !== 'heartbeat' && before.target !== after.target) || before.timeoutMs !== after.timeoutMs || before.warnDays !== after.warnDays ||
        (before.kind === 'heartbeat' && (before.intervalMs !== after.intervalMs || (before.graceMs ?? 0) !== (after.graceMs ?? 0)));
}
export function createMonitor(store: Store, raw: Record<string, unknown>, ctx: Context): { monitor: Monitor; credential: string | null } {
    const kind = raw.kind;
    if (kind !== 'http' && kind !== 'tls' && kind !== 'heartbeat')
        throw new Fault(400, 'Kind must be http, tls or heartbeat.');
    allowKeys(raw, kind === 'http' ? ['name', 'kind', 'target', 'intervalMs', 'timeoutMs'] : kind === 'tls' ? ['name', 'kind', 'target', 'intervalMs', 'timeoutMs', 'warnDays'] : ['name', 'kind', 'target', 'intervalMs', 'graceMs']);
    const name = text(raw.name, 'Name', 100);
    const fields: Partial<Monitor> = { name, kind };
    if (kind === 'heartbeat') {
        fields.intervalMs = integer(raw.intervalMs, 'Expected interval (ms)', HEARTBEAT_LIMITS.minIntervalMs, HEARTBEAT_LIMITS.maxIntervalMs);
        fields.graceMs = raw.graceMs === undefined ? defaultGrace(fields.intervalMs) : integer(raw.graceMs, 'Grace period (ms)', HEARTBEAT_LIMITS.minGraceMs, HEARTBEAT_LIMITS.maxGraceMs);
        fields.target = raw.target === undefined ? `Heartbeat from ${name}` : text(raw.target, 'Description', 200);
    }
    else {
        fields.target = validateTarget(kind, raw.target, ctx.egress);
        fields.intervalMs = raw.intervalMs === undefined ? (kind === 'tls' ? 3_600_000 : 60_000) : integer(raw.intervalMs, 'Interval (ms)', HTTP_INTERVAL.min, HTTP_INTERVAL.max);
        fields.timeoutMs = raw.timeoutMs === undefined ? 5000 : integer(raw.timeoutMs, 'Timeout (ms)', 1000, 30_000);
        if (kind === 'tls' && raw.warnDays !== undefined)
            fields.warnDays = integer(raw.warnDays, 'Warning threshold (days)', 1, 90);
    }
    return store.transaction(() => {
        const live = store.monitorsByMode('configured').filter(m => !m.archived);
        if (live.length >= MAX_LIVE_MONITORS)
            throw new Fault(409, `At most ${MAX_LIVE_MONITORS} live monitors are supported. Archive one first.`);
        if (live.some(m => m.name.toLowerCase() === name.toLowerCase()))
            throw new Fault(409, 'A live monitor with this name already exists.');
        const monitor = newMonitor({
            ...fields, id: `ui-${slug(name)}-${id('x').slice(2, 8)}`, name, kind, target: fields.target!,
            source: 'ui', createdAt: ctx.now, updatedAt: ctx.now, activatedAt: ctx.now,
        });
        store.putMonitor(monitor, kind === 'heartbeat' ? firstDeadline(monitor) : ctx.now);
        store.audit(ctx.actor, 'monitor.created', monitor.id, `Created ${kind} monitor "${name}" (owned by the UI).`, ctx.now);
        return { monitor, credential: kind === 'heartbeat' ? issueCredential(store, monitor.id, ctx.actor, ctx.now) : null };
    });
}
function editable(store: Store, monitorId: string): Monitor {
    const monitor = store.monitor(monitorId);
    if (!monitor || monitor.mode !== 'configured')
        throw new Fault(404, 'Live monitor not found.');
    if (monitor.archived)
        throw new Fault(409, 'This monitor is archived. History stays readable; create a new monitor to continue.');
    return monitor;
}
function ownedByUi(monitor: Monitor): void {
    if (ownerOf(monitor) !== 'ui')
        throw new Fault(409, 'This monitor is managed by the configuration file. Use "Take over in UI" to edit it here, or change the file.');
}
export function updateMonitor(store: Store, monitorId: string, raw: Record<string, unknown>, ctx: Context & { confirm: boolean }): Monitor {
    const { confirm: _ignored, ...patch } = raw as Record<string, unknown>;
    return store.transaction(() => {
        const before = editable(store, monitorId);
        ownedByUi(before);
        allowKeys(patch, before.kind === 'heartbeat' ? ['name', 'target', 'intervalMs', 'graceMs'] : before.kind === 'tls' ? ['name', 'target', 'intervalMs', 'timeoutMs', 'warnDays'] : ['name', 'target', 'intervalMs', 'timeoutMs']);
        const next: Monitor = { ...before };
        if (patch.name !== undefined) {
            next.name = text(patch.name, 'Name', 100);
            if (store.monitorsByMode('configured').some(m => m.id !== before.id && !m.archived && m.name.toLowerCase() === next.name.toLowerCase()))
                throw new Fault(409, 'A live monitor with this name already exists.');
        }
        if (before.kind === 'heartbeat') {
            if (patch.target !== undefined)
                next.target = text(patch.target, 'Description', 200);
            if (patch.intervalMs !== undefined)
                next.intervalMs = integer(patch.intervalMs, 'Expected interval (ms)', HEARTBEAT_LIMITS.minIntervalMs, HEARTBEAT_LIMITS.maxIntervalMs);
            if (patch.graceMs !== undefined)
                next.graceMs = integer(patch.graceMs, 'Grace period (ms)', HEARTBEAT_LIMITS.minGraceMs, HEARTBEAT_LIMITS.maxGraceMs);
        }
        else {
            if (patch.target !== undefined)
                next.target = validateTarget(before.kind as 'http' | 'tls', patch.target, ctx.egress);
            if (patch.intervalMs !== undefined)
                next.intervalMs = integer(patch.intervalMs, 'Interval (ms)', HTTP_INTERVAL.min, HTTP_INTERVAL.max);
            if (patch.timeoutMs !== undefined)
                next.timeoutMs = integer(patch.timeoutMs, 'Timeout (ms)', 1000, 30_000);
            if (before.kind === 'tls' && patch.warnDays !== undefined)
                next.warnDays = integer(patch.warnDays, 'Warning threshold (days)', 1, 90);
        }
        const changed = (Object.keys(patch) as (keyof Monitor)[]).filter(key => before[key] !== next[key]);
        if (!changed.length)
            return before;
        next.updatedAt = ctx.now;
        if (!semanticChange(before, next)) {
            store.putMonitor(next);
            if (next.kind !== 'heartbeat' && next.intervalMs !== before.intervalMs)
                store.reschedule(next.id, ctx.now + next.intervalMs);
            store.audit(ctx.actor, 'monitor.updated', next.id, `Updated ${changed.join(', ')}. Target revision unchanged.`, ctx.now);
            return next;
        }
        const active = store.activeIncidentFor(before.id);
        if (active && !ctx.confirm)
            throw new Fault(409, 'This change starts a new target revision and ends the open incident without a recovery. Confirm to continue.', { needsConfirmation: true, supersedes: [active.id] });
        const ended = endEpisodes(store, before.id, 'superseded', 'Monitor definition changed. Previous evidence is historical; no service recovery is inferred.', ctx.actor, ctx.now);
        const fresh: Monitor = {
            ...next, revision: id('rev'), status: 'unknown', failureStreak: 0, successStreak: 0, pendingFailureId: null,
            lastChecked: null, lastSignalAt: null, pausedUntil: 0, activatedAt: ctx.now, updatedAt: ctx.now,
        };
        store.putMonitor(fresh, fresh.kind === 'heartbeat' ? firstDeadline(fresh) : ctx.now);
        store.audit(ctx.actor, 'monitor.updated', fresh.id, `Updated ${changed.join(', ')}. New target revision started${ended.length ? `; ended ${ended.length} open incident(s) without inferring recovery` : ''}.`, ctx.now);
        return fresh;
    });
}
export function pauseMonitor(store: Store, monitorId: string, ctx: Pick<Context, 'actor' | 'now'>): Monitor {
    return store.transaction(() => {
        const monitor = editable(store, monitorId);
        if (monitor.paused)
            return monitor;
        const active = store.activeIncidentFor(monitor.id);
        if (active)
            store.invalidateProposals(active.id, 'Monitor was paused by an operator. Review a fresh response after resuming.', ctx.now);
        const next = { ...monitor, paused: true, updatedAt: ctx.now };
        store.putMonitor(next);
        store.audit(ctx.actor, 'monitor.paused', monitor.id, 'Monitoring paused. No new checks or deadline evaluations run until it is resumed.', ctx.now);
        return next;
    });
}
export function resumeMonitor(store: Store, monitorId: string, ctx: Pick<Context, 'actor' | 'now'>): Monitor {
    return store.transaction(() => {
        const monitor = editable(store, monitorId);
        if (!monitor.paused)
            return monitor;
        // Resuming never fabricates success: streaks reset, status is unknown and heartbeat deadlines restart from now.
        const next: Monitor = { ...monitor, paused: false, status: 'unknown', failureStreak: 0, successStreak: 0, pendingFailureId: null, activatedAt: ctx.now, updatedAt: ctx.now };
        store.putMonitor(next);
        store.reschedule(next.id, next.kind === 'heartbeat' ? firstDeadline(next) : ctx.now);
        store.audit(ctx.actor, 'monitor.resumed', monitor.id, 'Monitoring resumed from an unknown state. Health is not assumed.', ctx.now);
        return next;
    });
}
export function archiveMonitor(store: Store, monitorId: string, ctx: Pick<Context, 'actor' | 'now'>): Monitor {
    return store.transaction(() => {
        const monitor = editable(store, monitorId);
        ownedByUi(monitor);
        endEpisodes(store, monitor.id, 'removed', 'Monitor archived by an operator. This is not a recovery observation.', ctx.actor, ctx.now);
        const next = { ...monitor, archived: true, enabled: false, paused: false, updatedAt: ctx.now };
        store.putMonitor(next);
        revokeCredential(store, monitor.id, ctx.actor, ctx.now);
        store.audit(ctx.actor, 'monitor.archived', monitor.id, 'Monitor archived. History, incidents and audit records are kept.', ctx.now);
        return next;
    });
}
/** Explicit ownership transition: after this, the configuration file no longer controls the monitor. */
export function takeOver(store: Store, monitorId: string, ctx: Pick<Context, 'actor' | 'now'>): Monitor {
    return store.transaction(() => {
        const monitor = editable(store, monitorId);
        if (ownerOf(monitor) !== 'config')
            throw new Fault(409, 'Only configuration-managed monitors can be taken over.');
        const next = { ...monitor, source: 'ui' as const, updatedAt: ctx.now };
        store.putMonitor(next);
        store.audit(ctx.actor, 'monitor.ownership.changed', monitor.id, 'Ownership moved from the configuration file to the UI. The file entry is ignored from now on.', ctx.now);
        return next;
    });
}
