import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { Auth } from '../src/auth.js';
import { loadMonitors } from '../src/config.js';
import { restoreFile } from '../scripts/restore.js';
import { PASSWORD, cloudEnv, freePort, launch, root, until } from './spawn-helpers.js';

const have = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const dir = (t: { after(fn: () => void): void }) => { const d = mkdtempSync(join(tmpdir(), 'sentinel-ex-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const ex = (name: string) => join(root, 'examples/heartbeat', name);

async function live(t: { after(fn: () => void): void }) {
    const d = dir(t);
    writeFileSync(join(d, 'monitors.json'), JSON.stringify({ monitors: [] }));
    const seed = new Store(join(d, 'sentinel.db'));
    await new Auth(seed).createUser('alice', 'operator', PASSWORD);
    seed.close();
    const [port, hbPort] = [await freePort(), await freePort()];
    const server = launch(cloudEnv(d, port, { SENTINEL_HEARTBEAT_PORT: String(hbPort), SENTINEL_HEARTBEAT_HOST: '127.0.0.1' }));
    t.after(() => { if (server.child.exitCode === null) server.child.kill('SIGTERM'); });
    await until(() => /heartbeat ingress/.test(server.output()), 'server start');
    const origin = `http://127.0.0.1:${port}`;
    const api = async (method: string, path: string, data?: unknown, cookie = '') => {
        const r = await fetch(origin + path, { method, headers: { origin, ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
        return { status: r.status, body: await r.json() as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
    };
    const session = (await api('POST', '/api/login', { username: 'alice', password: PASSWORD })).cookie;
    const created = await api('POST', '/api/monitors', { name: 'Example job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, session);
    const tokenFile = join(d, 'hb-token');
    writeFileSync(tokenFile, created.body.credential as string, { mode: 0o600 });
    const env = { PATH: process.env.PATH ?? '', SENTINEL_URL: `http://127.0.0.1:${hbPort}`, SENTINEL_HB_ID: created.body.monitor.id as string, SENTINEL_HB_TOKEN_FILE: tokenFile };
    const detail = async () => (await api('GET', `/api/monitors/${env.SENTINEL_HB_ID}?mode=configured`, undefined, session)).body;
    return { d, api, session, env, tokenFile, hbPort, detail, token: created.body.credential as string };
}
const run = (cmd: string, args: string[], env: Record<string, string>) => spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 20_000 });

test('every shipped example config parses with the real loader', () => {
    for (const file of ['config/example.json', 'deploy/monitors.example.json'])
        assert.ok(loadMonitors(join(root, file)).length > 0, file);
});
test('curl, Python and Node examples each deliver a signal to a real server; replays are idempotent', { skip: !have('curl') || !have('python3') }, async t => {
    const f = await live(t);
    for (const [cmd, args] of [['bash', [ex('curl-ping.sh')]], ['python3', ['-I', ex('python-ping.py')]], [process.execPath, [ex('node-ping.mjs')]]] as const) {
        const result = run(cmd, [...args], { ...f.env, SENTINEL_RUN_ID: `run-${args[args.length - 1]!.split('/').pop()}` });
        assert.equal(result.status, 0, `${cmd}: ${result.stderr}`);
        assert.equal(JSON.parse(result.stdout.trim()).ok, true);
    }
    const detail = await f.detail();
    assert.equal(detail.summary.state, 'healthy');
    assert.equal(detail.heartbeat.signals.length, 3);
    const again = run('bash', [ex('curl-ping.sh')], { ...f.env, SENTINEL_RUN_ID: 'run-curl-ping.sh' });
    assert.equal(JSON.parse(again.stdout.trim()).duplicate, true, 'a retried run id is not counted twice');
    assert.equal((await f.detail()).heartbeat.signals.length, 3);
});
test('the examples refuse a group-readable token file and report a rejected token as a failure', { skip: !have('curl') || !have('python3') }, async t => {
    const f = await live(t);
    chmodSync(f.tokenFile, 0o644);
    for (const [cmd, args] of [['bash', [ex('curl-ping.sh')]], ['python3', ['-I', ex('python-ping.py')]], [process.execPath, [ex('node-ping.mjs')]]] as const) {
        const result = run(cmd, [...args], f.env);
        assert.equal(result.status, 2, `${cmd} must refuse a loose token file`);
        assert.ok(!(result.stdout + result.stderr).includes(f.token));
    }
    chmodSync(f.tokenFile, 0o600);
    writeFileSync(f.tokenFile, 'shb_' + 'A'.repeat(43), { mode: 0o600 });
    for (const [cmd, args] of [['bash', [ex('curl-ping.sh')]], ['python3', ['-I', ex('python-ping.py')]], [process.execPath, [ex('node-ping.mjs')]]] as const) {
        const result = run(cmd, [...args], f.env);
        assert.notEqual(result.status, 0, `${cmd} must fail on a 401`);
    }
    assert.equal((await f.detail()).heartbeat.signals.length, 0, 'no refused signal was recorded');
    const ingress = `http://127.0.0.1:${f.hbPort}`;
    for (const path of ['/api/health', '/api/workspace', '/']) assert.equal((await fetch(ingress + path)).status, 404, `ingress must not serve ${path}`);
});
test('the demo job does its work, reports only after verifying it, and stops cleanly', { skip: !have('curl') }, async t => {
    const f = await live(t);
    const work = join(f.d, 'work');
    const child = spawn('bash', [ex('demo-job.sh'), '1'], { env: { ...f.env, DEMO_WORKDIR: work }, detached: true, stdio: 'ignore' });
    t.after(() => { try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already stopped */ } });
    await until(async () => (await f.detail()).heartbeat.signals.length >= 3, 'three demo signals', 15_000);
    process.kill(-child.pid!, 'SIGTERM');
    const ledger = readFileSync(join(work, 'ledger.txt'), 'utf8').trim().split('\n');
    assert.ok(ledger.length >= 3 && ledger.every((line, i) => line.startsWith(`run ${i + 1} at `)), 'the ledger is the real work, one line per run');
    const detail = await f.detail();
    assert.ok(detail.heartbeat.signals.every((s: { runId: string }) => /^demo-\d{8}T\d{6}Z-\d+$/.test(s.runId)));
    const afterStop = detail.heartbeat.signals.length;
    await new Promise(r => setTimeout(r, 2500));
    assert.ok((await f.detail()).heartbeat.signals.length <= afterStop + 1, 'once stopped the job stops reporting');
});
test('backup-run.sh takes consistent online backups, prunes only hourly-*.db, and reports success only after the backup exists', { skip: !have('curl') }, async t => {
    const f = await live(t);
    const db = join(f.d, 'sentinel.db');
    const dest = join(f.d, 'backups');
    // A live, open database with a heartbeat monitor in it (the running server holds it open in WAL mode).
    const base = { PATH: process.env.PATH ?? '', SENTINEL_DB: db, SENTINEL_BACKUP_DIR: dest, SENTINEL_BACKUP_KEEP: '2', SENTINEL_NODE: process.execPath, SENTINEL_HEARTBEAT_URL: `${f.env.SENTINEL_URL}/hb/${f.env.SENTINEL_HB_ID}`, SENTINEL_HEARTBEAT_TOKEN_FILE: f.tokenFile };
    spawnSync('mkdir', ['-p', dest]);
    writeFileSync(join(dest, 'pre-keepme.db'), 'a pre-deploy backup that must survive');
    writeFileSync(join(dest, 'notes.txt'), 'unrelated');
    for (let n = 0; n < 4; n++) {
        const result = run('bash', [join(root, 'deploy/backup-run.sh')], base);
        assert.equal(result.status, 0, result.stderr);
        await new Promise(r => setTimeout(r, 1100));
    }
    const names = readdirSync(dest).sort();
    assert.equal(names.filter(n => /^hourly-.*\.db$/.test(n)).length, 2, 'only the newest two hourly backups remain');
    assert.equal(names.filter(n => /^hourly-.*\.db\.json$/.test(n)).length, 2, 'their manifests remain, pruned ones are gone with theirs');
    assert.ok(names.includes('pre-keepme.db') && names.includes('notes.txt'), 'other files are never touched');
    assert.ok(readdirSync(dest).every(n => !n.endsWith('.db-wal')), 'a backup is a single consistent file');
    const newest = names.filter(n => /^hourly-.*\.db$/.test(n)).pop()!;
    const restored = join(f.d, 'restored.db');
    restoreFile(join(dest, newest), restored);
    const check = new DatabaseSync(restored, { readOnly: true });
    t.after(() => check.close());
    assert.equal((check.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
    assert.equal((check.prepare('SELECT COUNT(*) AS n FROM heartbeat_credentials').get() as { n: number }).n, 1, 'the monitor and its credential digest are in the backup');
    assert.equal((await f.detail()).heartbeat.signals.length, 4, 'one heartbeat per successful backup');
    // No database yet is not an error, and sends no heartbeat.
    const empty = run('bash', [join(root, 'deploy/backup-run.sh')], { ...base, SENTINEL_DB: join(f.d, 'absent.db') });
    assert.equal(empty.status, 0);
    assert.equal((await f.detail()).heartbeat.signals.length, 4);
    // A failing backup never pings.
    const broken = run('bash', [join(root, 'deploy/backup-run.sh')], { ...base, SENTINEL_NODE: '/nonexistent/node' });
    assert.notEqual(broken.status, 0);
    assert.equal((await f.detail()).heartbeat.signals.length, 4, 'a failed backup is never reported as a success');
});
test('the shell senders keep the token out of every process argument list, and refuse a file that is not a token', { skip: !have('curl') }, async t => {
    const f = await live(t);
    const stub = join(f.d, 'stub');
    mkdirSync(stub);
    const log = join(f.d, 'argv.log');
    const realCurl = spawnSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).stdout.trim();
    // A stand-in curl that records the arguments it was given, then runs the real one.
    writeFileSync(join(stub, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${log}"\nexec "${realCurl}" "$@"\n`, { mode: 0o755 });
    const path = `${stub}:${process.env.PATH ?? ''}`;
    const ping = run('bash', [ex('curl-ping.sh')], { ...f.env, PATH: path });
    assert.equal(ping.status, 0, ping.stderr);
    const backup = run('bash', [join(root, 'deploy/backup-run.sh')], { PATH: path, SENTINEL_DB: join(f.d, 'sentinel.db'), SENTINEL_BACKUP_DIR: join(f.d, 'b'), SENTINEL_NODE: process.execPath,
        SENTINEL_HEARTBEAT_URL: `${f.env.SENTINEL_URL}/hb/${f.env.SENTINEL_HB_ID}`, SENTINEL_HEARTBEAT_TOKEN_FILE: f.tokenFile });
    assert.equal(backup.status, 0, backup.stderr);
    const argv = readFileSync(log, 'utf8');
    assert.ok(argv.includes('/hb/'), 'the stand-in saw both calls');
    assert.ok(!argv.includes(f.token) && !argv.includes('shb_'), 'no token in any argument');
    assert.equal((await f.detail()).heartbeat.signals.length, 2, 'both signals were accepted, so the stdin config worked');
    // A file that holds something else is refused, and the sender says nothing sensitive.
    writeFileSync(f.tokenFile, 'not a token\n', { mode: 0o600 });
    const refused = run('bash', [ex('curl-ping.sh')], { ...f.env, PATH: path });
    assert.equal(refused.status, 2);
    assert.ok(!(refused.stdout + refused.stderr).includes('not a token'));
    // A failed ping does not turn a successful backup into a failure. (Wait a second: a backup never overwrites one with the same stamp.)
    await new Promise(r => setTimeout(r, 1100));
    writeFileSync(f.tokenFile, f.token + '\n', { mode: 0o600 });
    const down = run('bash', [join(root, 'deploy/backup-run.sh')], { PATH: path, SENTINEL_DB: join(f.d, 'sentinel.db'), SENTINEL_BACKUP_DIR: join(f.d, 'b'), SENTINEL_NODE: process.execPath,
        SENTINEL_HEARTBEAT_URL: 'http://127.0.0.1:9/hb/none', SENTINEL_HEARTBEAT_TOKEN_FILE: f.tokenFile });
    assert.equal(down.status, 0, down.stderr);
    assert.match(down.stderr, /heartbeat could not be delivered/);
});
