import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { Auth } from '../src/auth.js';
import { PASSWORD, cloudEnv, freePort, launch, until } from './spawn-helpers.js';

test('cloud mode refuses to start without an operator, on an unsafe bind, or with a proxy override, and says why without leaking anything', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-proc-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'monitors.json'), JSON.stringify({ monitors: [] }));
    const port = await freePort();
    const noOperator = launch(cloudEnv(dir, port));
    const a = await noOperator.exited;
    assert.notEqual(a.code, 0);
    assert.match(noOperator.output(), /needs at least one operator account/);
    const wildcard = launch(cloudEnv(dir, port, { SENTINEL_HOST: '0.0.0.0' }));
    assert.notEqual((await wildcard.exited).code, 0);
    assert.match(wildcard.output(), /Wildcard|private/);
    const proxy = launch(cloudEnv(dir, port, { NODE_USE_ENV_PROXY: '1' }));
    assert.notEqual((await proxy.exited).code, 0);
    assert.match(proxy.output(), /proxy/);
    const demoSelector = await (async () => { const run = launch(cloudEnv(dir, port)); await run.exited; return run.output(); })();
    assert.ok(!/password|token|secret/i.test(demoSelector.replace(/operator account/g, '')), 'startup errors do not echo sensitive words or values');
});
test('the running server gives a distant host longer than 250 ms to accept a connection', async t => {
    // Seen on a VM in Korea: api.telegram.org took 282 ms to accept. At Node's default, the connection moved on to an
    // IPv6 address the VM had no route to, so alerts were never sent and checks of a healthy host were recorded as failing.
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-proc-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const report = 'import net from "node:net"; setTimeout(() => console.log("connect-window=" + net.getDefaultAutoSelectFamilyAttemptTimeout()), 300);';
    const run = launch({ SENTINEL_DB: join(dir, 'sentinel.db'), SENTINEL_PORT: String(await freePort()), NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(report)}` });
    t.after(() => { if (run.child.exitCode === null) run.child.kill('SIGKILL'); });
    await until(() => /connect-window=\d+/.test(run.output()), 'the reported connect window');
    assert.equal(Number(/connect-window=(\d+)/.exec(run.output())![1]), 2500);
    run.child.kill('SIGTERM');
    await run.exited;
});
test('a real process serves sign-in, accepts a heartbeat, exits cleanly on SIGTERM and keeps its state across a restart', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-proc-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'monitors.json'), JSON.stringify({ monitors: [] }));
    const dbPath = join(dir, 'sentinel.db');
    const seed = new Store(dbPath);
    await new Auth(seed).createUser('alice', 'operator', PASSWORD);
    seed.close();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const api = async (method: string, path: string, data?: unknown, cookie = '') => {
        const response = await fetch(origin + path, { method, headers: { origin, ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
        return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, any>, cookie: (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
    };
    const first = launch(cloudEnv(dir, port));
    t.after(() => { if (first.child.exitCode === null) first.child.kill('SIGKILL'); });
    await until(() => /Sentinel \(cloud\)/.test(first.output()), 'first start');
    assert.match(first.output(), /live monitoring, sign-in required/);
    assert.match(first.output(), /Telegram not configured/);
    assert.equal((await api('GET', '/api/health')).status, 200);
    assert.equal((await api('GET', '/api/workspace?mode=configured')).status, 401);
    assert.equal((await api('POST', '/api/session', { role: 'operator' })).status, 403, 'the demo role selector does not exist in cloud mode');
    const login = await api('POST', '/api/login', { username: 'alice', password: PASSWORD });
    assert.equal(login.status, 200);
    const created = await api('POST', '/api/monitors', { name: 'Hourly backup', kind: 'heartbeat', intervalMs: 3_600_000, graceMs: 300_000 }, login.cookie);
    assert.equal(created.status, 201);
    const token = created.body.credential as string, id = created.body.monitor.id as string;
    const beat = await fetch(`${origin}/hb/${id}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ runId: 'run-1' }) });
    assert.equal(beat.status, 200);
    first.child.kill('SIGTERM');
    const ended = await Promise.race([first.exited, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('did not exit within 10 s of SIGTERM')), 10_000))]);
    assert.deepEqual(ended, { code: 0, signal: null }, 'graceful shutdown exits 0');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal((db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    db.close();
    // Restart on the same files: the monitor, its last signal, its credential and the session store all survived.
    const second = launch(cloudEnv(dir, port));
    t.after(() => { if (second.child.exitCode === null) second.child.kill('SIGKILL'); });
    await until(() => /Sentinel \(cloud\)/.test(second.output()), 'second start');
    const again = await api('POST', '/api/login', { username: 'alice', password: PASSWORD });
    const detail = await api('GET', `/api/monitors/${id}?mode=configured`, undefined, again.cookie);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.summary.state, 'healthy');
    assert.equal(detail.body.heartbeat.credential.exists, true);
    const replay = await fetch(`${origin}/hb/${id}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ runId: 'run-1' }) });
    assert.equal((await replay.json() as { duplicate: boolean }).duplicate, true, 'run ids stay unique across restarts');
    for (const run of [first, second]) {
        assert.ok(!run.output().includes(token) && !run.output().includes(PASSWORD), 'neither the heartbeat token nor the password reaches the process output');
    }
    second.child.kill('SIGTERM');
    assert.equal((await second.exited).code, 0);
});
