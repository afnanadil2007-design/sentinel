import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Store } from './store.js';
import { Agent } from './agent.js';
import { Policy, requireOperator } from './policy.js';
import { Scheduler, DEFAULT_RETENTION_MS } from './scheduler.js';
import { Auth } from './auth.js';
import { Dispatcher, notificationSummary, queueTest, recentDeliveries, setNotificationsEnabled, type Notifier } from './notify.js';
import { acceptHeartbeat, credentialInfo, heartbeatStatus, issueCredential, revokeCredential, validRunId } from './heartbeat.js';
import { archiveMonitor, createMonitor, defaultEgress, guardedProbe, pauseMonitor, resumeMonitor, takeOver, updateMonitor, type EgressPolicy } from './monitors.js';
import { buildOverview } from './overview.js';
import { RateLimiter } from './limits.js';
import { Fault, type Principal, type Monitor, type Mode, type Workspace } from './types.js';
import { object, string, exactKeys } from './schema.js';
import type { checkMonitor } from './network.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sessionToken = (req: IncomingMessage): string | undefined =>
    /(?:^|;\s*)sentinel_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;
const HEARTBEAT_PATH = /^\/hb\/([A-Za-z0-9_-]{1,100})$/;
const ASSETS: Record<string, [
    string,
    string
]> = {
    '/': ['web/index.html', 'text/html; charset=utf-8'], '/index.html': ['web/index.html', 'text/html; charset=utf-8'],
    '/app.js': ['build/web/app.js', 'text/javascript; charset=utf-8'], '/views.js': ['build/web/views.js', 'text/javascript; charset=utf-8'], '/dom.js': ['build/web/dom.js', 'text/javascript; charset=utf-8'],
    '/live.js': ['build/web/live.js', 'text/javascript; charset=utf-8'],
    '/src/types.js': ['build/src/types.js', 'text/javascript; charset=utf-8'],
    '/src/freshness.js': ['build/src/freshness.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['web/styles.css', 'text/css; charset=utf-8'], '/favicon.svg': ['web/favicon.svg', 'image/svg+xml'],
    '/fonts/sans.woff2': ['web/fonts/sans.woff2', 'font/woff2'], '/fonts/serif.woff2': ['web/fonts/serif.woff2', 'font/woff2'], '/fonts/mono.woff2': ['web/fonts/mono.woff2', 'font/woff2'],
};
for (const name of ["foundation", "navigation", "queue", "incident", "response", "records", "live", "feedback", "responsive-wide", "responsive-small", "accessibility"])
    ASSETS[`/styles/${name}.css`] = [`web/styles/${name}.css`, "text/css; charset=utf-8"];
export interface AppOptions {
    scheduler?: Scheduler;
    /** `local` keeps the loopback demo role selector. `cloud` requires a real user and never offers it. */
    deployment?: 'local' | 'cloud';
    /** https origin of a trusted TLS-terminating proxy. Forwarded headers are never read. */
    publicOrigin?: string | null;
    egress?: EgressPolicy;
    notifier?: Notifier | null;
    clock?: () => number;
    probe?: typeof checkMonitor;
    retentionMs?: number;
    heartbeatHosts?: string[];
    heartbeatListener?: boolean;
}
export function application(store: Store, root: string, options: AppOptions = {}) {
    const clock = options.clock ?? Date.now;
    const deployment = options.deployment ?? 'local';
    const publicOrigin = options.publicOrigin ?? null;
    const publicHost = publicOrigin ? new URL(publicOrigin).host : null;
    const egress = options.egress ?? defaultEgress();
    const scheduler = options.scheduler ?? new Scheduler(store, guardedProbe(egress, options.probe), clock, options.retentionMs ?? DEFAULT_RETENTION_MS);
    const policy = new Policy(store, clock), agent = new Agent(store, clock);
    const auth = new Auth(store, clock);
    const dispatcher = new Dispatcher(store, options.notifier ?? null, clock);
    const sessions = new Map<string, {
        principal: Principal;
        expires: number;
    }>();
    const rateLimits = new Map<string, {
        count: number;
        until: number;
    }>();
    const heartbeatLimit = new RateLimiter(2000);
    const rejectionAudit = new RateLimiter(10);
    function authenticated(req: IncomingMessage): Principal {
        const token = sessionToken(req);
        if (deployment === 'cloud') {
            const principal = auth.session(token);
            if (!principal)
                throw new Fault(401, 'Sign in to continue.');
            return principal;
        }
        const entry = token ? sessions.get(digest(token)) : undefined;
        if (!entry || entry.expires < clock())
            throw new Fault(401, 'Open a local session to continue.');
        return entry.principal;
    }
    const cookie = (value: string, maxAge: number) => `sentinel_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${publicOrigin ? '; Secure' : ''}`;
    async function heartbeat(req: IncomingMessage, res: ServerResponse, monitorId: string): Promise<void> {
        res.setHeader('www-authenticate', 'Bearer realm="sentinel-heartbeat"');
        if (req.method !== 'POST')
            throw new Fault(405, 'Heartbeats are sent with POST.');
        const source = req.socket.remoteAddress ?? 'unknown';
        if (!heartbeatLimit.hit(`${source}|${monitorId}`, 60, 60_000, clock()))
            throw new Fault(429, 'Too many heartbeat requests. Retry after a minute.');
        const header = /^Bearer (shb_[A-Za-z0-9_-]{20,80})$/.exec(String(req.headers.authorization ?? ''));
        const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim();
        const data = await body(req, 1024, true);
        if (Object.keys(data).length && type !== 'application/json')
            throw new Fault(415, 'Send JSON with content-type application/json, or no body.');
        if (Object.keys(data).some(key => key !== 'runId'))
            throw new Fault(400, 'Only an optional runId may be sent. Timestamps are assigned by the server.');
        if (data.runId !== undefined && !validRunId(data.runId))
            throw new Fault(400, 'runId must be 1 to 64 characters: letters, digits, dot, colon, dash or underscore.');
        try {
            if (!header)
                throw new Fault(401, 'Heartbeat rejected.');
            const result = acceptHeartbeat(store, monitorId, header[1]!, (data.runId as string | undefined) ?? null, clock());
            send(res, 200, { ok: true, duplicate: result.duplicate, recovered: result.recovered, nextDeadline: new Date(result.nextDeadline).toISOString(), receivedAt: new Date(result.receivedAt).toISOString() });
        }
        catch (error) {
            if (error instanceof Fault && error.status === 401 && rejectionAudit.hit('rejected', 1, 60_000, clock()))
                store.audit('request', 'heartbeat.rejected', 'system', 'A heartbeat request was rejected (at most one record per minute).', clock());
            throw error;
        }
    }
    function handler(ingressOnly: boolean) {
        return async (req: IncomingMessage, res: ServerResponse) => {
            const requestId = randomBytes(5).toString('hex');
            res.setHeader('x-content-type-options', 'nosniff');
            res.setHeader('referrer-policy', 'no-referrer');
            res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
            res.setHeader('cache-control', 'no-store');
            res.setHeader('x-request-id', requestId);
            if (publicOrigin)
                res.setHeader('strict-transport-security', 'max-age=31536000');
            try {
                const host = req.headers.host ?? '';
                const allowed = ingressOnly
                    ? LOOPBACK_HOST.test(host) || (options.heartbeatHosts ?? []).includes(host.toLowerCase())
                    : LOOPBACK_HOST.test(host) || host === publicHost;
                if (!allowed)
                    throw new Fault(403, 'This console does not serve that host name.');
                const url = new URL(req.url ?? '/', `http://${host}`);
                const hb = HEARTBEAT_PATH.exec(url.pathname);
                if (hb) {
                    await heartbeat(req, res, hb[1]!);
                    return;
                }
                if (ingressOnly)
                    throw new Fault(404, 'Not found.');
                const bucketKey = req.socket.remoteAddress ?? 'unknown';
                const bucket = rateLimits.get(bucketKey) ?? { count: 0, until: clock() + 60000 };
                if (bucket.until < clock()) {
                    bucket.count = 0;
                    bucket.until = clock() + 60000;
                }
                if (++bucket.count > 500)
                    throw new Fault(429, 'Too many requests. Wait a minute before retrying.');
                rateLimits.set(bucketKey, bucket);
                if (rateLimits.size > 1000)
                    for (const [key, value] of rateLimits)
                        if (value.until < clock())
                            rateLimits.delete(key);
                if (!['GET', 'HEAD'].includes(req.method ?? '')) {
                    const expected = publicOrigin && host === publicHost ? publicOrigin : `http://${host}`;
                    if (req.headers.origin !== expected || req.headers['content-type']?.split(';')[0] !== 'application/json')
                        throw new Fault(403, 'A same-origin JSON request is required.');
                }
                if (url.pathname === '/api/health' && req.method === 'GET') {
                    send(res, 200, { ok: true, schema: store.schemaVersion() });
                    return;
                }
                if (url.pathname === '/api/session' && req.method === 'GET') {
                    let principal: Principal | null = null;
                    try {
                        principal = authenticated(req);
                    }
                    catch { /* No session yet. */ }
                    send(res, 200, { session: principal, deployment });
                    return;
                }
                if (url.pathname === '/api/session' && req.method === 'POST') {
                    if (deployment === 'cloud')
                        throw new Fault(403, 'Demonstration sessions are disabled on this deployment. Sign in with a user account.');
                    const data = await body(req);
                    exactKeys(data, ['role']);
                    if (data.role !== 'viewer' && data.role !== 'operator')
                        throw new Fault(400, 'Choose viewer or operator.');
                    if (sessions.size >= 100)
                        for (const [key, entry] of sessions)
                            if (entry.expires < clock())
                                sessions.delete(key);
                    if (sessions.size >= 100)
                        throw new Fault(429, 'Local session limit reached; restart the console.');
                    const token = randomBytes(32).toString('hex');
                    const principal: Principal = { id: `local-${data.role}-${randomBytes(4).toString('hex')}`, role: data.role };
                    sessions.set(digest(token), { principal, expires: clock() + 8 * 3600000 });
                    res.setHeader('set-cookie', cookie(token, 28800));
                    store.audit(principal.id, 'session.opened', 'system', `Local demonstration session: ${principal.role}.`);
                    send(res, 200, { session: principal, deployment });
                    return;
                }
                if (url.pathname === '/api/login' && req.method === 'POST') {
                    if (deployment !== 'cloud')
                        throw new Fault(404, 'API route not found.');
                    const data = await body(req);
                    exactKeys(data, ['username', 'password']);
                    const session = await auth.login(data.username, data.password, req.socket.remoteAddress ?? 'unknown', sessionToken(req));
                    res.setHeader('set-cookie', cookie(session.token, Math.floor((session.expiresAt - clock()) / 1000)));
                    send(res, 200, { session: session.principal, deployment });
                    return;
                }
                if (url.pathname.startsWith('/api/')) {
                    const principal = authenticated(req);
                    if (url.pathname === '/api/session' && req.method === 'DELETE') {
                        const token = sessionToken(req);
                        if (token) {
                            if (deployment === 'cloud')
                                auth.logout(token);
                            else
                                sessions.delete(digest(token));
                        }
                        res.setHeader('set-cookie', cookie('', 0));
                        send(res, 200, { ok: true });
                        return;
                    }
                    const mode: Mode = url.searchParams.get('mode') === 'configured' ? 'configured' : 'sample';
                    if (req.method === 'GET' && url.pathname === '/api/workspace') {
                        const incidents = store.workspaceIncidents(mode);
                        const payload: Workspace & { deployment: string } = {
                            mode, monitors: store.monitorsByMode(mode).slice(-200),
                            incidents, proposals: store.proposalsForIncidents(incidents.map(incident => incident.id)),
                            killSwitch: store.control('kill-switch') === 'true',
                            scheduler: { enabled: true, lastTick: scheduler.lastTick }, session: principal, at: clock(), deployment,
                        };
                        send(res, 200, payload);
                        return;
                    }
                    if (req.method === 'GET' && url.pathname === '/api/overview') {
                        send(res, 200, buildOverview(store, mode, clock(), { lastTick: scheduler.lastTick, startedAt: scheduler.startedAt, telegramConfigured: dispatcher.configured }));
                        return;
                    }
                    if (req.method === 'GET' && url.pathname === '/api/audit') {
                        const before = url.searchParams.get('before');
                        const entries = store.audits(undefined, before ? Number(before) : undefined, 50);
                        send(res, 200, { entries, next: entries.length === 50 ? entries.at(-1)!.sequence : null });
                        return;
                    }
                    if (req.method === 'GET' && url.pathname === '/api/notifications') {
                        send(res, 200, { ...notificationSummary(store, dispatcher.configured), deliveries: recentDeliveries(store, 20) });
                        return;
                    }
                    const one = /^\/api\/monitors\/([A-Za-z0-9_.-]{1,100})$/.exec(url.pathname);
                    if (req.method === 'GET' && one) {
                        const monitor = store.monitor(one[1]!);
                        if (!monitor || monitor.mode !== mode)
                            throw new Fault(404, 'Monitor not found.');
                        const summary = buildOverview(store, mode, clock(), { lastTick: scheduler.lastTick, startedAt: scheduler.startedAt, telegramConfigured: dispatcher.configured }).monitors.find(m => m.id === monitor.id) ?? null;
                        const hb = mode === 'configured' && monitor.kind === 'heartbeat';
                        send(res, 200, {
                            monitor, summary, observations: store.observations(monitor.id).slice(0, 20),
                            heartbeat: hb ? { credential: credentialInfo(store, monitor.id), status: heartbeatStatus(monitor, clock()), signals: (store.db.prepare('SELECT run_id AS runId, received_at AS receivedAt FROM heartbeat_signals WHERE monitor_id=? ORDER BY received_at DESC LIMIT 10').all(monitor.id)) } : null,
                        });
                        return;
                    }
                    if (req.method === 'GET' && url.pathname.startsWith('/api/incidents/')) {
                        const incident = store.incident(url.pathname.slice('/api/incidents/'.length));
                        if (!incident)
                            throw new Fault(404, 'Incident not found.');
                        send(res, 200, { incident, monitor: incident.monitorSnapshot, observations: store.incidentObservations(incident), unassignedObservations: incident.provenance === 'legacy-ambiguous' ? store.observations(incident.monitorId).filter(o => o.provenance === 'legacy-ambiguous') : [], proposals: store.proposalsForIncident(incident.id), audit: store.audits(incident.id) });
                        return;
                    }
                    requireOperator(principal);
                    const data = await body(req);
                    const ctx = () => ({ actor: principal.id, now: clock(), egress });
                    if (req.method === 'POST' && url.pathname === '/api/proposals') {
                        exactKeys(data, ['incidentId']);
                        send(res, 201, agent.propose(string(data.incidentId, 'Incident ID', 100), principal.id));
                        return;
                    }
                    if (req.method === 'POST' && url.pathname === '/api/controls') {
                        exactKeys(data, ['enabled']);
                        if (typeof data.enabled !== 'boolean')
                            throw new Fault(400, 'enabled must be boolean.');
                        policy.setKillSwitch(data.enabled, principal);
                        send(res, 200, { enabled: data.enabled });
                        return;
                    }
                    if (req.method === 'POST' && url.pathname === '/api/monitors') {
                        send(res, 201, createMonitor(store, data, ctx()));
                        return;
                    }
                    const action = /^\/api\/monitors\/([A-Za-z0-9_.-]{1,100})\/(update|pause|resume|archive|take-over|heartbeat\/rotate|heartbeat\/revoke)$/.exec(url.pathname);
                    if (req.method === 'POST' && action) {
                        const monitorId = action[1]!;
                        const name = action[2]!;
                        if (name === 'update') {
                            const { confirm, ...patch } = data;
                            if (confirm !== undefined && typeof confirm !== 'boolean')
                                throw new Fault(400, 'confirm must be boolean.');
                            send(res, 200, { monitor: updateMonitor(store, monitorId, patch, { ...ctx(), confirm: confirm === true }) });
                            return;
                        }
                        if (name === 'archive') {
                            exactKeys(data, ['confirm']);
                            if (data.confirm !== true)
                                throw new Fault(400, 'Archiving needs confirm: true.');
                            send(res, 200, { monitor: archiveMonitor(store, monitorId, ctx()) });
                            return;
                        }
                        exactKeys(data, []);
                        if (name === 'pause')
                            send(res, 200, { monitor: pauseMonitor(store, monitorId, ctx()) });
                        else if (name === 'resume')
                            send(res, 200, { monitor: resumeMonitor(store, monitorId, ctx()) });
                        else if (name === 'take-over')
                            send(res, 200, { monitor: takeOver(store, monitorId, ctx()) });
                        else if (name === 'heartbeat/rotate')
                            send(res, 200, { credential: issueCredential(store, monitorId, principal.id, clock()) });
                        else
                            send(res, 200, { revoked: revokeCredential(store, monitorId, principal.id, clock()) });
                        return;
                    }
                    if (req.method === 'POST' && url.pathname === '/api/notifications/test') {
                        exactKeys(data, []);
                        if (!dispatcher.configured)
                            throw new Fault(409, 'Telegram is not configured on this server. Nothing was queued.');
                        const row = queueTest(store, clock());
                        void dispatcher.tick().catch(() => undefined);
                        send(res, 202, { queued: row });
                        return;
                    }
                    if (req.method === 'POST' && url.pathname === '/api/notifications/enabled') {
                        exactKeys(data, ['enabled']);
                        if (typeof data.enabled !== 'boolean')
                            throw new Fault(400, 'enabled must be boolean.');
                        setNotificationsEnabled(store, data.enabled, principal.id, clock());
                        send(res, 200, { enabled: data.enabled });
                        return;
                    }
                    const match = /^\/api\/proposals\/([^/]+)\/(approve|execute|reject)$/.exec(url.pathname);
                    if (match && req.method === 'POST') {
                        const proposalId = match[1]!;
                        if (match[2] === 'approve') {
                            exactKeys(data, ['reviewDigest']);
                            send(res, 200, policy.approve(proposalId, principal, 300000, string(data.reviewDigest, 'Reviewed context digest', 64)));
                            return;
                        }
                        if (match[2] === 'reject') {
                            exactKeys(data, []);
                            policy.reject(proposalId, principal);
                            send(res, 200, { ok: true });
                            return;
                        }
                        exactKeys(data, ['action', 'args', 'token']);
                        send(res, 200, policy.execute(proposalId, data.action, data.args, data.token, principal));
                        return;
                    }
                    throw new Fault(404, 'API route not found.');
                }
                if (req.method !== 'GET' && req.method !== 'HEAD')
                    throw new Fault(405, 'Method not allowed.');
                const asset = ASSETS[url.pathname];
                if (!asset)
                    throw new Fault(404, 'Page not found.');
                const contents = await readFile(resolve(root, asset[0]));
                res.writeHead(200, { 'content-type': asset[1] });
                res.end(req.method === 'HEAD' ? undefined : contents);
            }
            catch (error) {
                const status = error instanceof Fault ? error.status : 500;
                if (status === 401 || status === 403)
                    store.audit('request', 'authorization.denied', 'system', `${req.method} request denied (${requestId}).`, clock());
                send(res, status, { error: error instanceof Fault ? error.message : `Request failed. Reference ${requestId}.`, requestId, ...(error instanceof Fault && error.details !== undefined ? { details: error.details } : {}) });
            }
        };
    }
    const tune = (server: Server) => { server.requestTimeout = 10000; server.headersTimeout = 10000; return server; };
    const server = tune(createServer(handler(false)));
    const heartbeatServer = options.heartbeatListener ? tune(createServer(handler(true))) : null;
    return { server, heartbeatServer, scheduler, dispatcher, policy, agent, auth };
}
async function body(req: IncomingMessage, limit = 16384, optional = false): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += piece.length;
        if (size > limit)
            throw new Fault(413, `Request exceeds ${limit >= 1024 ? Math.round(limit / 1024) + ' KB' : limit + ' bytes'}.`);
        chunks.push(piece);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try {
        return object(JSON.parse(text || '{}'));
    }
    catch (error) {
        if (error instanceof Fault)
            throw error;
        if (optional && !text.trim())
            return {};
        throw new Fault(400, 'Request body must be valid JSON.');
    }
}
function send(res: ServerResponse, status: number, data: unknown): void { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); }
export type { Monitor };
