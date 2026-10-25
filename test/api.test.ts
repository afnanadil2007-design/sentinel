import { test } from 'node:test';
import { request } from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { application } from '../src/server.js';
import { fixture } from './helpers.js';
async function setup(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const f = fixture(), app = application(f.store, fileURLToPath(new URL('../../', import.meta.url)));
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(app.server.address() as {
        port: number;
    }).port}`;
    t.after(async () => { await new Promise<void>(resolve => app.server.close(() => resolve())); f.cleanup(); });
    const login = async (role: string) => {
        const response = await fetch(`${origin}/api/session`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ role }) });
        return response.headers.get('set-cookie')!.split(';')[0]!;
    };
    const post = (path: string, data: unknown, cookie = '', extra: Record<string, string> = {}) => fetch(origin + path, { method: 'POST', headers: { origin, 'content-type': 'application/json', cookie, ...extra }, body: JSON.stringify(data) });
    return { ...f, ...app, origin, login, post };
}
test('API requires authentication; demo cookie is HttpOnly, same-site and bounded', async (t) => {
    const f = await setup(t);
    assert.equal((await fetch(f.origin + '/api/workspace')).status, 401);
    const response = await f.post('/api/session', { role: 'operator' });
    assert.match(response.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/);
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await fetch(f.origin + '/api/workspace', { headers: { cookie } })).status, 200);
});
test('viewer cannot propose or change controls; same-origin and JSON checks prevent CSRF', async (t) => {
    const f = await setup(t), cookie = await f.login('viewer');
    assert.equal((await f.post('/api/proposals', { incidentId: f.incident.id }, cookie)).status, 403);
    assert.equal((await f.post('/api/controls', { enabled: true }, cookie)).status, 403);
    assert.equal((await f.post('/api/session', { role: 'operator' }, '', { origin: 'https://attacker.example' })).status, 403);
    assert.equal((await f.post('/api/session', { role: 'operator' }, '', { 'content-type': 'text/plain' })).status, 403);
});
test('full API review/approve/execute journey records one authorized state change', async (t) => {
    const f = await setup(t), cookie = await f.login('operator');
    const approved = await f.post(`/api/proposals/${f.proposal.id}/approve`, { reviewDigest: f.proposal.contextDigest }, cookie);
    assert.equal(approved.status, 200);
    const { token } = await approved.json() as {
        token: string;
    };
    const result = await f.post(`/api/proposals/${f.proposal.id}/execute`, { action: f.proposal.action, args: f.proposal.args, token }, cookie);
    assert.equal(result.status, 200);
    const replay = await f.post(`/api/proposals/${f.proposal.id}/execute`, { action: f.proposal.action, args: f.proposal.args, token }, cookie);
    assert.equal(replay.status, 409);
    assert.equal(f.store.incident(f.incident.id)?.state, 'acknowledged');
});
test('API rejects malformed and oversized JSON; static traversal and rebinding hosts are denied', async (t) => {
    const f = await setup(t), cookie = await f.login('operator');
    assert.equal((await fetch(f.origin + '/api/proposals', { method: 'POST', headers: { cookie, origin: f.origin, 'content-type': 'application/json' }, body: '{broken' })).status, 400);
    assert.equal((await f.post('/api/proposals', { incidentId: 'x'.repeat(17000) }, cookie)).status, 413);
    assert.equal((await fetch(f.origin + '/src/store.ts')).status, 404);
    const guarded = await new Promise<number | undefined>((resolve, reject) => { const req = request(f.origin + '/', { headers: { host: 'attacker.example' } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); });
    assert.equal(guarded, 403);
    const page = await fetch(f.origin + '/');
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
});
test('historical API exposes the original target and episode evidence; review digest is mandatory', async (t) => {
    const f = await setup(t);
    const cookie = await f.login('operator');
    const { newMonitor, recordObservation } = await import('../src/lifecycle.js');
    const { reconcileMonitors } = await import('../src/config.js');
    const monitor = newMonitor({ id: 'configured-history', name: 'History', kind: 'http', target: 'https://a.example' });
    reconcileMonitors(f.store, [monitor]);
    let incidentId = '';
    for (const n of [1, 2]) {
        const incident = recordObservation(f.store, {
            id: `history-${n}`, monitorId: monitor.id, at: Date.now(), outcome: 'failing', message: 'Synthetic historical check',
            latencyMs: null, statusCode: 503, daysRemaining: null, source: 'fixture', mode: 'configured',
        });
        if (incident)
            incidentId = incident.id;
    }
    reconcileMonitors(f.store, [{ ...monitor, target: 'https://b.example' }]);
    const response = await fetch(`${f.origin}/api/incidents/${incidentId}`, { headers: { cookie } });
    const detail = await response.json() as import('../src/types.js').IncidentDetail;
    assert.equal(detail.incident.state, 'superseded');
    assert.equal(detail.monitor?.target, 'https://a.example');
    assert.deepEqual(detail.observations.map(o => o.id).sort(), ['history-1', 'history-2']);
    assert.equal((await f.post(`/api/proposals/${f.proposal.id}/approve`, {}, cookie)).status, 400);
    assert.equal((await f.post(`/api/proposals/${f.proposal.id}/approve`, { reviewDigest: 'wrong' }, cookie)).status, 409);
});

test('health reports the applied storage schema, not an API version', async t => {
    const f = await setup(t);
    const health = await fetch(f.origin + '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true, schema: 2 });
    assert.equal(f.store.schemaVersion(), 2);
});

test('workspace includes only incidents and proposals from the selected mode', async t => {
    const f = await setup(t);
    const cookie = await f.login('operator');
    const workspace = await fetch(f.origin + '/api/workspace?mode=sample', { headers: { cookie } });
    const sample = await workspace.json() as import('../src/types.js').Workspace;
    assert.ok(sample.proposals.some(proposal => proposal.id === f.proposal.id));
    assert.ok(sample.incidents.every(incident => incident.mode === 'sample'));
    const configured = await fetch(f.origin + '/api/workspace?mode=configured', { headers: { cookie } });
    const empty = await configured.json() as import('../src/types.js').Workspace;
    assert.deepEqual(empty.incidents, []);
    assert.deepEqual(empty.proposals, []);
});

test('logout ignores similarly named cookies and revokes only the authenticated session', async t => {
    const f = await setup(t);
    const cookie = await f.login('operator');
    const otherCookie = await f.login('operator');
    const logout = await fetch(f.origin + '/api/session', {
        method: 'DELETE', headers: { origin: f.origin, 'content-type': 'application/json', cookie: `not_${otherCookie}; ${cookie}` },
        body: '{}',
    });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(f.origin + '/api/workspace', { headers: { cookie: otherCookie } })).status, 200);
    assert.equal((await fetch(f.origin + '/api/workspace', { headers: { cookie } })).status, 401);
});
