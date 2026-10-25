import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Store } from './store.js';
import { Agent } from './agent.js';
import { Policy, requireOperator } from './policy.js';
import { Scheduler } from './scheduler.js';
import { Fault, type Principal, type Monitor, type Incident, type Proposal, type Mode } from './types.js';
import { object, string, exactKeys } from './schema.js';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sessionToken = (req: IncomingMessage): string | undefined =>
    /(?:^|;\s*)sentinel_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
const ASSETS: Record<string, [
    string,
    string
]> = {
    '/': ['web/index.html', 'text/html; charset=utf-8'], '/index.html': ['web/index.html', 'text/html; charset=utf-8'],
    '/app.js': ['build/web/app.js', 'text/javascript; charset=utf-8'], '/views.js': ['build/web/views.js', 'text/javascript; charset=utf-8'], '/dom.js': ['build/web/dom.js', 'text/javascript; charset=utf-8'],
    '/src/types.js': ['build/src/types.js', 'text/javascript; charset=utf-8'],
    '/src/freshness.js': ['build/src/freshness.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['web/styles.css', 'text/css; charset=utf-8'], '/favicon.svg': ['web/favicon.svg', 'image/svg+xml'],
    '/fonts/sans.woff2': ['web/fonts/sans.woff2', 'font/woff2'], '/fonts/serif.woff2': ['web/fonts/serif.woff2', 'font/woff2'], '/fonts/mono.woff2': ['web/fonts/mono.woff2', 'font/woff2'],
};
for (const name of ["foundation", "navigation", "queue", "incident", "response", "records", "feedback", "responsive-wide", "responsive-small", "accessibility"])
    ASSETS[`/styles/${name}.css`] = [`web/styles/${name}.css`, "text/css; charset=utf-8"];
export function application(store: Store, root: string, scheduler = new Scheduler(store)) {
    const policy = new Policy(store), agent = new Agent(store);
    const sessions = new Map<string, {
        principal: Principal;
        expires: number;
    }>();
    const rateLimits = new Map<string, {
        count: number;
        until: number;
    }>();
    function authenticated(req: IncomingMessage): Principal {
        const token = sessionToken(req);
        const entry = token ? sessions.get(digest(token)) : undefined;
        if (!entry || entry.expires < Date.now())
            throw new Fault(401, 'Open a local session to continue.');
        return entry.principal;
    }
    const server = createServer(async (req, res) => {
        const requestId = randomBytes(5).toString('hex');
        res.setHeader('x-content-type-options', 'nosniff');
        res.setHeader('referrer-policy', 'no-referrer');
        res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
        res.setHeader('cache-control', 'no-store');
        res.setHeader('x-request-id', requestId);
        try {
            const host = req.headers.host ?? '';
            if (!/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host))
                throw new Fault(403, 'This console accepts loopback hosts only.');
            const url = new URL(req.url ?? '/', `http://${host}`);
            const bucketKey = req.socket.remoteAddress ?? 'unknown';
            const bucket = rateLimits.get(bucketKey) ?? { count: 0, until: Date.now() + 60000 };
            if (bucket.until < Date.now()) {
                bucket.count = 0;
                bucket.until = Date.now() + 60000;
            }
            if (++bucket.count > 500)
                throw new Fault(429, 'Too many requests. Wait a minute before retrying.');
            rateLimits.set(bucketKey, bucket);
            if (rateLimits.size > 1000)
                for (const [key, value] of rateLimits)
                    if (value.until < Date.now())
                        rateLimits.delete(key);
            if (!['GET', 'HEAD'].includes(req.method ?? '')) {
                if (req.headers.origin !== `http://${host}` || req.headers['content-type']?.split(';')[0] !== 'application/json')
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
                catch { /* No local session yet. */ }
                send(res, 200, { session: principal });
                return;
            }
            if (url.pathname === '/api/session' && req.method === 'POST') {
                const data = await body(req);
                exactKeys(data, ['role']);
                if (data.role !== 'viewer' && data.role !== 'operator')
                    throw new Fault(400, 'Choose viewer or operator.');
                if (sessions.size >= 100)
                    for (const [key, entry] of sessions)
                        if (entry.expires < Date.now())
                            sessions.delete(key);
                if (sessions.size >= 100)
                    throw new Fault(429, 'Local session limit reached; restart the console.');
                const token = randomBytes(32).toString('hex');
                const principal: Principal = { id: `local-${data.role}-${randomBytes(4).toString('hex')}`, role: data.role };
                sessions.set(digest(token), { principal, expires: Date.now() + 8 * 3600000 });
                res.setHeader('set-cookie', `sentinel_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);
                store.audit(principal.id, 'session.opened', 'system', `Local demonstration session: ${principal.role}.`);
                send(res, 200, { session: principal });
                return;
            }
            if (url.pathname.startsWith('/api/')) {
                const principal = authenticated(req);
                if (url.pathname === '/api/session' && req.method === 'DELETE') {
                    const token = sessionToken(req);
                    if (token)
                        sessions.delete(digest(token));
                    res.setHeader('set-cookie', 'sentinel_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
                    send(res, 200, { ok: true });
                    return;
                }
                const mode: Mode = url.searchParams.get('mode') === 'configured' ? 'configured' : 'sample';
                if (req.method === 'GET' && url.pathname === '/api/workspace') {
                    const incidents = store.list<Incident>('incidents').filter(incident => incident.mode === mode);
                    const incidentIds = new Set(incidents.map(incident => incident.id));
                    send(res, 200, {
                        mode, monitors: store.list<Monitor>('monitors').filter(monitor => monitor.mode === mode),
                        incidents, proposals: store.list<Proposal>('proposals').filter(proposal => incidentIds.has(proposal.incidentId)),
                        killSwitch: store.control('kill-switch') === 'true',
                        scheduler: { enabled: true, lastTick: scheduler.lastTick }, session: principal, at: Date.now(),
                    });
                    return;
                }
                if (req.method === 'GET' && url.pathname === '/api/audit') {
                    send(res, 200, { entries: store.audits() });
                    return;
                }
                if (req.method === 'GET' && url.pathname.startsWith('/api/incidents/')) {
                    const incident = store.incident(url.pathname.slice('/api/incidents/'.length));
                    if (!incident)
                        throw new Fault(404, 'Incident not found.');
                    send(res, 200, { incident, monitor: incident.monitorSnapshot, observations: store.incidentObservations(incident), unassignedObservations: incident.provenance === 'legacy-ambiguous' ? store.observations(incident.monitorId).filter(o => o.provenance === 'legacy-ambiguous') : [], proposals: store.list<Proposal>('proposals').filter(p => p.incidentId === incident.id), audit: store.audits(incident.id) });
                    return;
                }
                requireOperator(principal);
                const data = await body(req);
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
                store.audit('request', 'authorization.denied', 'system', `${req.method} request denied (${requestId}).`);
            send(res, status, { error: error instanceof Fault ? error.message : `Request failed. Reference ${requestId}.`, requestId });
        }
    });
    server.requestTimeout = 10000;
    server.headersTimeout = 10000;
    return { server, scheduler, policy, agent };
}
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    let text = '';
    for await (const chunk of req) {
        text += String(chunk);
        if (Buffer.byteLength(text) > 16384)
            throw new Fault(413, 'Request exceeds 16 KB.');
    }
    try {
        return object(JSON.parse(text || '{}'));
    }
    catch (error) {
        if (error instanceof Fault)
            throw error;
        throw new Fault(400, 'Request body must be valid JSON.');
    }
}
function send(res: ServerResponse, status: number, data: unknown): void { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); }
