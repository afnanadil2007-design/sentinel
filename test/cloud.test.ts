import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { application, type AppOptions } from '../src/server.js';
import { Auth, hashPassword, SESSION_ABSOLUTE_MS, SESSION_IDLE_MS, verifyPassword } from '../src/auth.js';
import { loadRuntime } from '../src/runtime.js';
import { newMonitor } from '../src/lifecycle.js';
import { reconcileMonitors } from '../src/config.js';
import type { Notifier, SendResult } from '../src/notify.js';

const T0 = 2_000_000_000_000;
const root = fileURLToPath(new URL('../../', import.meta.url));
const PASSWORD = 'correct horse battery staple';
const CHEAP = { N: 1024, r: 8, p: 1, keylen: 32 };
class Fake implements Notifier {
    readonly channel = 'telegram' as const;
    sent: string[] = [];
    async send(text: string): Promise<SendResult> { this.sent.push(text); return { ok: true, providerMessageId: String(this.sent.length) }; }
}
async function cloud(t: { after(fn: () => Promise<void> | void): void }, options: AppOptions = {}) {
    const store = new Store(':memory:');
    const time = { now: T0 };
    const fake = new Fake();
    const app = application(store, root, { deployment: 'cloud', clock: () => time.now, notifier: fake, ...options });
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    t.after(async () => { await new Promise<void>(resolve => { app.server.close(() => resolve()); app.server.closeAllConnections(); }); store.close(); });
    // Cheap scrypt parameters only for fixtures; the production hash path has its own test.
    const hash = await hashPassword(PASSWORD, CHEAP);
    for (const [username, role] of [['alice', 'operator'], ['victor', 'viewer']] as const)
        store.db.prepare('INSERT INTO users(username,role,password_hash,created_at) VALUES(?,?,?,?)').run(username, role, hash, T0);
    const raw = (method: string, path: string, data?: unknown, headers: Record<string, string> = {}) => fetch(origin + path, {
        method, headers: { origin, ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const login = async (username: string, password = PASSWORD, cookie = '') => {
        const response = await raw('POST', '/api/login', { username, password }, cookie ? { cookie } : {});
        return { status: response.status, cookie: (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '', header: response.headers.get('set-cookie') ?? '', body: await response.json() as Record<string, any> };
    };
    const as = async (username: string) => { const result = await login(username); assert.equal(result.status, 200); return result.cookie; };
    const call = async (method: string, path: string, data: unknown, cookie: string) => {
        const response = await raw(method, path, data, { cookie });
        return { status: response.status, body: await response.json() as Record<string, any> };
    };
    return { store, app, fake, origin, time, raw, login, as, call };
}
const status = (result: { status: number }) => result.status;

test('runtime configuration fails closed: binds, origins, proxies, database path and secret files', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-rt-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cloudEnv = { SENTINEL_MODE: 'cloud', SENTINEL_DB: '/var/lib/sentinel/sentinel.db' };
    assert.equal(loadRuntime({}).mode, 'local');
    assert.equal(loadRuntime({}).host, '127.0.0.1');
    assert.throws(() => loadRuntime({ SENTINEL_MODE: 'prod' }), /local or cloud/);
    assert.throws(() => loadRuntime({ SENTINEL_HOST: '10.0.0.4' }), /loopback only/, 'local mode never leaves loopback');
    assert.throws(() => loadRuntime({ ...cloudEnv, SENTINEL_HOST: '0.0.0.0' }), /Wildcard|private/);
    assert.throws(() => loadRuntime({ ...cloudEnv, SENTINEL_HOST: '::' }), /Wildcard|private/);
    assert.throws(() => loadRuntime({ ...cloudEnv, SENTINEL_HOST: '93.184.216.34' }), /private/);
    assert.throws(() => loadRuntime({ ...cloudEnv, SENTINEL_HOST: 'example.org' }), /private/);
    assert.equal(loadRuntime({ ...cloudEnv, SENTINEL_HOST: '10.0.0.4' }).host, '10.0.0.4');
    assert.throws(() => loadRuntime({ SENTINEL_MODE: 'cloud' }), /absolute SENTINEL_DB|SENTINEL_DB/);
    assert.throws(() => loadRuntime({ SENTINEL_MODE: 'cloud', SENTINEL_DB: 'data/x.db' }), /absolute/);
    assert.throws(() => loadRuntime({ ...cloudEnv, SENTINEL_PUBLIC_ORIGIN: 'http://sentinel.example' }), /https/);
    assert.throws(() => loadRuntime({ ...cloudEnv, SENTINEL_PUBLIC_ORIGIN: 'https://sentinel.example/path' }), /bare https origin/);
    assert.throws(() => loadRuntime({ SENTINEL_PUBLIC_ORIGIN: 'https://sentinel.example' }), /cloud mode only/);
    assert.equal(loadRuntime({ ...cloudEnv, SENTINEL_PUBLIC_ORIGIN: 'https://sentinel.example' }).publicOrigin, 'https://sentinel.example');
    assert.throws(() => loadRuntime({ NODE_USE_ENV_PROXY: '1' }), /proxy/);
    assert.throws(() => loadRuntime({ SENTINEL_PORT: '80' }), /1024/);
    assert.throws(() => loadRuntime({ SENTINEL_HEARTBEAT_PORT: '4317' }), /different/);
    assert.throws(() => loadRuntime({ SENTINEL_HEARTBEAT_PORT: '4400', SENTINEL_HEARTBEAT_HOST: '0.0.0.0' }), /wildcard/i);
    assert.throws(() => loadRuntime({ SENTINEL_HEARTBEAT_PORT: '4400', SENTINEL_HEARTBEAT_HOST: '8.8.8.8' }), /public binds are refused/);
    assert.throws(() => loadRuntime({ SENTINEL_HEARTBEAT_PORT: '4400', SENTINEL_HEARTBEAT_HOST: 'ingress.example' }), /public binds are refused/);
    assert.equal(loadRuntime({ SENTINEL_HEARTBEAT_PORT: '4400', SENTINEL_HEARTBEAT_HOST: '10.0.0.4' }).heartbeat?.host, '10.0.0.4');
    assert.throws(() => loadRuntime({ SENTINEL_ALLOWED_PORTS: '443,99999' }), /ports/);
    assert.throws(() => loadRuntime({ SENTINEL_ALLOWED_HOSTS: 'ok.example,bad host' }), /host names/);
    assert.deepEqual(loadRuntime({ SENTINEL_ALLOWED_HOSTS: 'Example.org, *.example.net' }).egress.allowedHosts, ['example.org', '*.example.net']);
    const token = join(dir, 'token'), chat = join(dir, 'chat');
    writeFileSync(token, '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK\n', { mode: 0o600 });
    writeFileSync(chat, '-1001234567890\n', { mode: 0o600 });
    assert.deepEqual(loadRuntime({ SENTINEL_TELEGRAM_TOKEN_FILE: token, SENTINEL_TELEGRAM_CHAT_FILE: chat }).telegram, { token: '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK', chatId: '-1001234567890' });
    assert.equal(loadRuntime({}).telegram, null);
    assert.throws(() => loadRuntime({ SENTINEL_TELEGRAM_TOKEN_FILE: token }), /both/, 'a half-configured bot is an error, not silent');
    chmodSync(token, 0o644);
    assert.throws(() => loadRuntime({ SENTINEL_TELEGRAM_TOKEN_FILE: token, SENTINEL_TELEGRAM_CHAT_FILE: chat }), /mode 0600/);
    const creds = mkdtempSync(join(dir, 'creds-'));
    writeFileSync(join(creds, 'telegram-token'), '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK', { mode: 0o400 });
    writeFileSync(join(creds, 'telegram-chat'), '42', { mode: 0o400 });
    assert.equal(loadRuntime({ CREDENTIALS_DIRECTORY: creds }).telegram?.chatId, '42', 'systemd credentials directory is honoured');
});
test('scrypt hashes verify, differ per salt, carry their parameters and reject tampering and absurd parameters', async () => {
    const a = await hashPassword(PASSWORD), b = await hashPassword(PASSWORD);
    assert.notEqual(a, b);
    assert.match(a, /^scrypt\$65536\$8\$1\$/);
    assert.equal(await verifyPassword(PASSWORD, a), true);
    assert.equal(await verifyPassword(PASSWORD + 'x', a), false);
    assert.equal(await verifyPassword(PASSWORD, a.replace('$65536$', '$2147483648$')), false, 'a stored hash cannot request unbounded memory');
    assert.equal(await verifyPassword(PASSWORD, 'plaintext'), false);
});
test('auth management: password policy, duplicate users, password change and disable revoke sessions', async t => {
    const f = await cloud(t);
    const auth = new Auth(f.store, () => T0);
    await assert.rejects(() => auth.createUser('bob', 'operator', 'short'), /12 to 256/);
    await assert.rejects(() => auth.createUser('bob', 'operator', 'aaaaaaaaaaaaaa'), /variety/);
    await assert.rejects(() => auth.createUser('Bad Name', 'operator', PASSWORD), /Usernames/);
    await auth.createUser('bob', 'viewer', PASSWORD);
    await assert.rejects(() => auth.createUser('bob', 'operator', PASSWORD), /already exists/);
    const cookie = await f.as('bob');
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, cookie)), 200);
    await auth.setPassword('bob', 'a different long passphrase');
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, cookie)), 401, 'a password change revokes every session');
    assert.equal((await f.login('bob', PASSWORD)).status, 401);
    assert.equal((await f.login('bob', 'a different long passphrase')).status, 200);
    auth.disableUser('bob');
    assert.equal((await f.login('bob', 'a different long passphrase')).status, 401);
    assert.ok(f.store.audits().every(a => !a.detail.includes(PASSWORD)), 'passwords are never logged');
});
test('cloud mode: no demo role selector, login endpoint exists, anonymous access is denied everywhere', async t => {
    const f = await cloud(t);
    assert.equal((await f.raw('POST', '/api/session', { role: 'operator' })).status, 403);
    assert.equal((await f.raw('GET', '/api/workspace')).status, 401);
    assert.equal((await f.raw('GET', '/api/overview?mode=configured')).status, 401);
    assert.equal((await f.raw('GET', '/api/audit')).status, 401);
    assert.equal((await f.raw('POST', '/api/monitors', { name: 'x' })).status, 401);
    const me = await (await f.raw('GET', '/api/session')).json() as Record<string, unknown>;
    assert.deepEqual(me, { session: null, deployment: 'cloud' });
    const local = application(new Store(':memory:'), root);
    await new Promise<void>(resolve => local.server.listen(0, '127.0.0.1', resolve));
    const localOrigin = `http://127.0.0.1:${(local.server.address() as { port: number }).port}`;
    t.after(() => { local.server.close(); });
    const hidden = await fetch(localOrigin + '/api/login', { method: 'POST', headers: { origin: localOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'a', password: 'b' }) });
    assert.equal(hidden.status, 404, 'the login route does not exist in local demo mode');
});
test('sign-in: generic failure for unknown user and wrong password, cookie attributes, lockout, logout, fixation, expiry', async t => {
    const f = await cloud(t);
    const wrong = await f.login('alice', 'not the password');
    const unknown = await f.login('nobody', PASSWORD);
    assert.deepEqual([wrong.status, wrong.body.error], [401, 'Invalid username or password.']);
    assert.deepEqual([unknown.status, unknown.body.error], [401, 'Invalid username or password.']);
    assert.equal((await f.raw('POST', '/api/login', { username: 'alice' })).status, 400, 'exact keys required');
    const ok = await f.login('alice');
    assert.equal(ok.status, 200);
    assert.match(ok.header, /HttpOnly; SameSite=Strict; Path=\//);
    assert.doesNotMatch(ok.header, /Secure/, 'plain-HTTP loopback tunnel must still work');
    assert.deepEqual(ok.body.session, { id: 'user:alice', role: 'operator' });
    assert.match(ok.cookie, /^sentinel_session=[a-f0-9]{64}$/);
    // Fixation: signing in again with a cookie in hand destroys that cookie and issues a different one.
    const second = await f.login('alice', PASSWORD, ok.cookie);
    assert.notEqual(second.cookie, ok.cookie);
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, ok.cookie)), 401);
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, second.cookie)), 200);
    // Logout revokes server-side: replaying the old cookie fails.
    assert.equal(status(await f.call('DELETE', '/api/session', {}, second.cookie)), 200);
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, second.cookie)), 401);
    // Idle and absolute expiry.
    const idle = await f.as('alice');
    f.time.now += SESSION_IDLE_MS + 1;
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, idle)), 401);
    // A session that is used often enough never idles out, but still dies at the absolute limit.
    const absolute = await f.as('alice');
    for (let n = 1; n <= 6; n++) {
        f.time.now += SESSION_IDLE_MS - 60_000;
        assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, absolute)), 200, `still valid after ${n} active windows`);
    }
    f.time.now += SESSION_IDLE_MS - 60_000;
    assert.ok(f.time.now - T0 > SESSION_ABSOLUTE_MS, 'past the absolute lifetime');
    assert.equal(status(await f.call('GET', '/api/workspace?mode=configured', undefined, absolute)), 401);
    // Five wrong passwords lock the account for a while, even for the right password.
    for (let n = 0; n < 5; n++) await f.login('victor', 'wrong password ' + n);
    assert.equal((await f.login('victor')).status, 429);
    f.time.now += 6 * 60_000;
    assert.equal((await f.login('victor')).status, 200);
    assert.ok(f.store.audits().some(a => a.kind === 'login.failed'));
    assert.ok(f.store.audits().every(a => !a.detail.includes('not the password')));
});
test('with a trusted https origin the cookie is Secure, only that origin and loopback are served, and forwarded headers are ignored', async t => {
    const f = await cloud(t, { publicOrigin: 'https://sentinel.example' });
    const ok = await f.login('alice');
    assert.match(ok.header, /; Secure/);
    const viaProxy = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
        const url = new URL(f.origin + '/api/health');
        const req = request(url, { headers }, res => { res.resume(); resolve(res.statusCode); });
        req.on('error', reject);
        req.end();
    });
    assert.equal(await viaProxy({ host: 'sentinel.example' }), 200);
    assert.equal(await viaProxy({ host: 'attacker.example' }), 403);
    assert.equal(await viaProxy({ host: '127.0.0.1', 'x-forwarded-host': 'attacker.example', 'x-forwarded-proto': 'https' }), 200, 'forwarded headers are not read');
    const post = (host: string, origin: string) => new Promise<number | undefined>((resolve, reject) => {
        const req = request(new URL(f.origin + '/api/login'), { method: 'POST', headers: { host, origin, 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); });
        req.on('error', reject);
        req.end(JSON.stringify({ username: 'alice', password: 'x' }));
    });
    assert.equal(await post('sentinel.example', 'https://sentinel.example'), 401, 'matching origin reaches the login check');
    assert.equal(await post('sentinel.example', 'http://sentinel.example'), 403);
    assert.equal(await post('sentinel.example', 'https://attacker.example'), 403);
});
test('every mutation route refuses a viewer and an anonymous caller; the operator is allowed', async t => {
    const f = await cloud(t);
    reconcileMonitors(f.store, [newMonitor({ id: 'configured-site', name: 'Site', kind: 'http', target: 'https://example.org', source: 'config' })], T0);
    const viewer = await f.as('victor'), operator = await f.as('alice');
    const created = await f.call('POST', '/api/monitors', { name: 'Backup', kind: 'heartbeat', intervalMs: 60_000 }, operator);
    assert.equal(created.status, 201);
    const id = created.body.monitor.id as string;
    const routes: [string, string, unknown][] = [
        ['POST', '/api/monitors', { name: 'x', kind: 'heartbeat', intervalMs: 60_000 }],
        ['POST', `/api/monitors/${id}/update`, { name: 'Renamed' }], ['POST', `/api/monitors/${id}/pause`, {}], ['POST', `/api/monitors/${id}/resume`, {}],
        ['POST', `/api/monitors/${id}/archive`, { confirm: true }], ['POST', '/api/monitors/configured-site/take-over', {}],
        ['POST', `/api/monitors/${id}/heartbeat/rotate`, {}], ['POST', `/api/monitors/${id}/heartbeat/revoke`, {}],
        ['POST', '/api/notifications/test', {}], ['POST', '/api/notifications/enabled', { enabled: false }],
        ['POST', '/api/controls', { enabled: true }], ['POST', '/api/proposals', { incidentId: 'x' }],
    ];
    for (const [method, path, data] of routes) {
        assert.equal((await f.raw(method, path, data)).status, 401, `anonymous ${path}`);
        assert.equal(status(await f.call(method, path, data, viewer)), 403, `viewer ${path}`);
    }
    for (const path of ['/api/overview?mode=configured', '/api/workspace?mode=configured', `/api/monitors/${id}?mode=configured`, '/api/notifications', '/api/audit'])
        assert.equal(status(await f.call('GET', path, undefined, viewer)), 200, `viewer may read ${path}`);
    assert.equal(status(await f.call('POST', `/api/monitors/${id}/pause`, {}, operator)), 200);
});
test('monitor API journey: create, inspect, edit with confirmation, pause, resume, rotate, revoke, archive; the credential is shown once', async t => {
    const f = await cloud(t);
    const operator = await f.as('alice');
    const bad = await f.call('POST', '/api/monitors', { name: 'x', kind: 'heartbeat', intervalMs: 60_000, role: 'admin' }, operator);
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Unexpected field/);
    const created = await f.call('POST', '/api/monitors', { name: 'Hourly backup', kind: 'heartbeat', intervalMs: 3_600_000, graceMs: 300_000 }, operator);
    assert.equal(created.status, 201);
    const token = created.body.credential as string;
    assert.match(token, /^shb_/);
    const id = created.body.monitor.id as string;
    // Nothing a viewer or operator can fetch later contains the raw credential.
    const everywhere = JSON.stringify([
        (await f.call('GET', `/api/monitors/${id}?mode=configured`, undefined, operator)).body, (await f.call('GET', '/api/overview?mode=configured', undefined, operator)).body,
        (await f.call('GET', '/api/workspace?mode=configured', undefined, operator)).body, (await f.call('GET', '/api/audit', undefined, operator)).body,
        (await f.call('GET', '/api/notifications', undefined, operator)).body,
    ]);
    assert.ok(!everywhere.includes(token));
    const detail = (await f.call('GET', `/api/monitors/${id}?mode=configured`, undefined, operator)).body;
    assert.equal(detail.heartbeat.credential.exists, true);
    assert.equal(detail.summary.state, 'pending');
    assert.equal((await f.call('POST', `/api/monitors/${id}/archive`, { confirm: false }, operator)).status, 400);
    assert.equal((await f.call('POST', `/api/monitors/${id}/update`, { graceMs: 'long' }, operator)).status, 400);
    const edited = await f.call('POST', `/api/monitors/${id}/update`, { graceMs: 600_000, confirm: false }, operator);
    assert.equal(edited.status, 200, 'a semantic edit with no open incident needs no confirmation');
    assert.notEqual(edited.body.monitor.revision, created.body.monitor.revision);
    const rotated = await f.call('POST', `/api/monitors/${id}/heartbeat/rotate`, {}, operator);
    assert.notEqual(rotated.body.credential, token);
    assert.equal((await f.call('POST', `/api/monitors/${id}/pause`, {}, operator)).body.monitor.paused, true);
    assert.equal((await f.call('POST', `/api/monitors/${id}/resume`, {}, operator)).body.monitor.paused, false);
    assert.equal((await f.call('POST', `/api/monitors/${id}/heartbeat/revoke`, {}, operator)).body.revoked, true);
    assert.equal((await f.call('POST', `/api/monitors/${id}/archive`, { confirm: true }, operator)).status, 200);
    const overview = (await f.call('GET', '/api/overview?mode=configured', undefined, operator)).body;
    assert.equal(overview.monitors.length, 0);
    assert.equal(overview.counts.archived, 1);
    assert.equal((await f.call('GET', `/api/monitors/${id}?mode=configured`, undefined, operator)).status, 200, 'history of an archived monitor stays readable');
    assert.equal((await f.call('GET', `/api/monitors/${id}?mode=sample`, undefined, operator)).status, 404, 'live monitors are not visible in sample mode');
});
test('heartbeat route: bearer only, strict body, server-owned time, generic failures, no cookie or dashboard access', async t => {
    const f = await cloud(t);
    const operator = await f.as('alice');
    const created = await f.call('POST', '/api/monitors', { name: 'Backup', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, operator);
    const token = created.body.credential as string, id = created.body.monitor.id as string;
    const hb = (path: string, init: { method?: string; token?: string | null; body?: string; type?: string | null; cookie?: string } = {}) => fetch(f.origin + path, {
        method: init.method ?? 'POST',
        headers: { ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? token}` }), ...(init.type === null ? {} : init.body !== undefined ? { 'content-type': init.type ?? 'application/json' } : {}), ...(init.cookie ? { cookie: init.cookie } : {}) },
        ...(init.body === undefined ? {} : { body: init.body }),
    });
    const good = await hb(`/hb/${id}`);
    assert.equal(good.status, 200);
    const body = await good.json() as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.duplicate, false);
    assert.equal(body.receivedAt, new Date(T0).toISOString());
    assert.equal(body.nextDeadline, new Date(T0 + 70_000).toISOString());
    assert.ok(!JSON.stringify(body).includes(token));
    assert.equal((await hb(`/hb/${id}`, { body: JSON.stringify({ runId: 'job-1' }) })).status, 200);
    assert.equal((await (await hb(`/hb/${id}`, { body: JSON.stringify({ runId: 'job-1' }) })).json() as { duplicate: boolean }).duplicate, true);
    assert.equal((await hb(`/hb/${id}`, { token: null })).status, 401);
    assert.equal((await hb(`/hb/${id}`, { token: 'shb_' + 'A'.repeat(43) })).status, 401);
    assert.equal((await hb(`/hb/${id}`, { token: 'not-a-token' })).status, 401);
    assert.equal((await hb('/hb/does-not-exist')).status, 401, 'unknown monitors answer exactly like wrong credentials');
    assert.equal((await hb(`/hb/${id}`, { method: 'GET', token: null })).status, 405);
    assert.equal((await hb(`/hb/${id}`, { body: '{"at":1}' })).status, 400, 'client timestamps are not accepted');
    assert.equal((await hb(`/hb/${id}`, { body: JSON.stringify({ runId: 'bad id with spaces' }) })).status, 400);
    assert.equal((await hb(`/hb/${id}`, { body: JSON.stringify({ runId: 'x'.repeat(65) }) })).status, 400);
    assert.equal((await hb(`/hb/${id}`, { body: '{"runId":"a"}', type: 'text/plain' })).status, 415);
    assert.equal((await hb(`/hb/${id}`, { body: JSON.stringify({ runId: 'a'.repeat(2000) }) })).status, 413);
    assert.equal((await hb(`/hb/${id}`, { body: '{broken' })).status, 400);
    assert.equal((await hb(`/hb/${id}`, { token: null, cookie: operator })).status, 401, 'a dashboard session cookie is not heartbeat authority');
    const dashboard = await fetch(f.origin + '/api/workspace?mode=configured', { headers: { authorization: `Bearer ${token}` } });
    assert.equal(dashboard.status, 401, 'a heartbeat credential cannot read the dashboard API');
    assert.equal((await fetch(f.origin + `/api/monitors/${id}/pause`, { method: 'POST', headers: { origin: f.origin, 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}' })).status, 401);
    const preflight = await fetch(f.origin + `/hb/${id}`, { method: 'OPTIONS', headers: { origin: 'https://attacker.example', 'access-control-request-method': 'POST' } });
    assert.equal(preflight.status, 405);
    assert.equal(preflight.headers.get('access-control-allow-origin'), null, 'no CORS grant for any origin');
    assert.equal(f.store.observations(id).filter(o => o.outcome === 'healthy').length, 2, 'only the two valid, non-duplicate signals became observations');
    assert.equal(f.store.list('incidents').length, 0, 'authentication failures create no incidents');
    await call(f, operator, 'POST', `/api/monitors/${id}/pause`, {});
    assert.equal((await hb(`/hb/${id}`)).status, 409);
    for (const audit of f.store.audits())
        assert.ok(!audit.detail.includes(token) && !audit.target.includes(token));
});
test('heartbeat requests are rate limited per source and monitor, with bounded memory', async t => {
    const f = await cloud(t);
    const operator = await f.as('alice');
    const created = await f.call('POST', '/api/monitors', { name: 'Backup', kind: 'heartbeat', intervalMs: 60_000 }, operator);
    const token = created.body.credential as string, id = created.body.monitor.id as string;
    let limited = 0;
    for (let n = 0; n < 70; n++) {
        const response = await fetch(f.origin + `/hb/${id}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ runId: `r${n}` }) });
        if (response.status === 429) limited++;
    }
    assert.equal(limited, 10, 'the 61st request within a minute is refused');
    f.time.now += 61_000;
    assert.equal((await fetch(f.origin + `/hb/${id}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status, 200);
});
test('the optional ingress listener serves heartbeats and nothing else', async t => {
    const f = await cloud(t, { heartbeatListener: true, heartbeatHosts: ['hb.example'] });
    const operator = await f.as('alice');
    const created = await f.call('POST', '/api/monitors', { name: 'Backup', kind: 'heartbeat', intervalMs: 60_000 }, operator);
    const token = created.body.credential as string, id = created.body.monitor.id as string;
    await new Promise<void>(resolve => f.app.heartbeatServer!.listen(0, '127.0.0.1', resolve));
    t.after(() => { f.app.heartbeatServer!.close(); f.app.heartbeatServer!.closeAllConnections(); });
    const ingress = `http://127.0.0.1:${(f.app.heartbeatServer!.address() as { port: number }).port}`;
    assert.equal((await fetch(`${ingress}/hb/${id}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status, 200);
    for (const path of ['/', '/api/health', '/api/workspace', '/api/session', '/app.js', '/api/login'])
        assert.equal((await fetch(ingress + path)).status, 404, `ingress must not serve ${path}`);
    assert.equal((await fetch(`${ingress}/api/login`, { method: 'POST', headers: { origin: ingress, 'content-type': 'application/json' }, body: '{}' })).status, 404);
    const forgedHost = await new Promise<number | undefined>((resolve, reject) => { const req = request(`${ingress}/hb/${id}`, { method: 'POST', headers: { host: 'attacker.example', authorization: `Bearer ${token}` } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); });
    assert.equal(forgedHost, 403);
    const named = await new Promise<number | undefined>((resolve, reject) => { const req = request(`${ingress}/hb/${id}`, { method: 'POST', headers: { host: 'hb.example', authorization: `Bearer ${token}` } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); });
    assert.equal(named, 200);
});
test('overview of an empty live workspace claims nothing: zero monitors, zero green, an honest notification state', async t => {
    const f = await cloud(t, { notifier: null });
    const viewer = await f.as('victor');
    const live = (await f.call('GET', '/api/overview?mode=configured', undefined, viewer)).body;
    assert.deepEqual(live.counts, { enabled: 0, healthy: 0, failing: 0, unknown: 0, paused: 0, archived: 0 });
    assert.equal(live.monitors.length, 0);
    assert.equal(live.notifications.state, 'not-configured');
    const sample = (await f.call('GET', '/api/overview?mode=sample', undefined, viewer)).body;
    assert.equal(sample.monitors.length, 0, 'a cloud database holds no fictional fixtures');
    assert.equal(status(await f.call('POST', '/api/notifications/test', {}, await f.as('alice'))), 409);
});
test('notification settings: test delivery is operator initiated, rate limited and recorded; pause holds events', async t => {
    const f = await cloud(t);
    const operator = await f.as('alice');
    const first = await f.call('POST', '/api/notifications/test', {}, operator);
    assert.equal(first.status, 202);
    for (let n = 0; n < 50 && !f.fake.sent.length; n++) await new Promise(r => setTimeout(r, 20));
    assert.match(f.fake.sent[0] ?? '', /^Sentinel test message/);
    assert.equal((await f.call('POST', '/api/notifications/test', {}, operator)).status, 429);
    const list = (await f.call('GET', '/api/notifications', undefined, operator)).body;
    assert.equal(list.state, 'enabled');
    assert.equal(list.deliveries[0].kind, 'test');
    assert.equal(list.deliveries[0].state, 'sent');
    assert.ok(!JSON.stringify(list).includes('chat'), 'no recipient detail is exposed');
    assert.equal((await f.call('POST', '/api/notifications/enabled', { enabled: false }, operator)).status, 200);
    assert.equal((await f.call('GET', '/api/notifications', undefined, operator)).body.state, 'disabled');
});
async function call(f: Awaited<ReturnType<typeof cloud>>, cookie: string, method: string, path: string, data: unknown) { return f.call(method, path, data, cookie); }
