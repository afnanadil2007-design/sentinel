import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { SCHEMA_VERSION } from '../src/migrations.js';
import { Agent } from '../src/agent.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { seedSamples } from '../src/seed.js';
import { createMonitor, defaultEgress } from '../src/monitors.js';
import { acceptHeartbeat } from '../src/heartbeat.js';
import { backupFile } from '../scripts/backup.js';
import { restoreFile } from '../scripts/restore.js';
import type { Monitor } from '../src/types.js';

const T0 = 2_000_000_000_000;
const PRESERVED = ['monitors', 'monitor_revisions', 'observations', 'incidents', 'proposals', 'approvals', 'controls', 'audit', 'check_runs'];
function digest(db: DatabaseSync, tables = PRESERVED): string {
    const hash = createHash('sha256');
    for (const table of tables) hash.update(table + JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
    return hash.digest('hex');
}
const tmp = (t: { after(fn: () => void): void }) => { const dir = mkdtempSync(join(tmpdir(), 'sentinel-mig3-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
/** A genuine v2 database: built by the real migrations, then v3 objects and fields removed exactly as v2 never had them. */
function makeV2(path: string): void {
    const store = new Store(path);
    store.putMonitor(newMonitor({ id: 'configured-api', name: 'API', kind: 'http', target: 'https://example.org', source: 'config' }));
    seedSamples(store, T0);
    for (const n of [1, 2]) recordObservation(store, { id: `o${n}`, monitorId: 'configured-api', at: T0 + n, outcome: 'failing', message: 'Original symptom', latencyMs: null, statusCode: 503, daysRemaining: null, source: 'fixture', mode: 'configured' });
    const incident = store.list<{ id: string; monitorId: string }>('incidents').find(i => i.monitorId === 'configured-api')!;
    const proposal = new Agent(store, () => T0 + 3).propose(incident.id, 'operator');
    store.db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?)').run('ap1', proposal.id, 'binding', 'token-hash', T0 + 999, null, 'operator');
    store.close();
    const db = new DatabaseSync(path);
    db.exec(`DROP TABLE sessions; DROP TABLE users; DROP TABLE outbox; DROP TABLE heartbeat_signals; DROP TABLE heartbeat_credentials;
        DROP INDEX incident_monitor; DROP INDEX proposal_incident; DELETE FROM schema_migrations WHERE version=3`);
    for (const row of db.prepare('SELECT id,data FROM monitors').all() as { id: string; data: string }[]) {
        const monitor = JSON.parse(row.data) as Partial<Monitor>;
        delete monitor.source; delete monitor.createdAt; delete monitor.updatedAt; delete monitor.activatedAt;
        db.prepare('UPDATE monitors SET data=? WHERE id=?').run(JSON.stringify(monitor), row.id);
    }
    db.close();
}
const raw = (path: string) => new DatabaseSync(path, { readOnly: true });
const names = (db: DatabaseSync, type: 'table' | 'index') => (db.prepare('SELECT name FROM sqlite_master WHERE type=? ORDER BY name').all(type) as { name: string }[]).map(r => r.name);

test('v2 upgrades to v3: new tables and indexes appear, every pre-existing evidence, audit, approval and key row is byte-identical, ownership is backfilled', t => {
    const path = join(tmp(t), 'v2.db');
    makeV2(path);
    let db = raw(path);
    assert.equal((db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v, 2);
    assert.ok(!names(db, 'table').includes('outbox'));
    const before = digest(db, PRESERVED.filter(n => n !== 'monitors'));
    const sourcesBefore = (db.prepare('SELECT data FROM monitors').all() as { data: string }[]).map(r => JSON.parse(r.data).source);
    assert.ok(sourcesBefore.every(s => s === undefined));
    db.close();
    const store = new Store(path);
    t.after(() => store.close());
    db = raw(path);
    t.after(() => db.close());
    assert.equal(SCHEMA_VERSION, 3);
    assert.equal((db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v, 3);
    for (const table of ['heartbeat_credentials', 'heartbeat_signals', 'outbox', 'users', 'sessions']) assert.ok(names(db, 'table').includes(table), table);
    for (const index of ['heartbeat_run_unique', 'outbox_due', 'incident_monitor', 'proposal_incident', 'one_active_incident']) assert.ok(names(db, 'index').includes(index), index);
    assert.equal(digest(db, PRESERVED.filter(n => n !== 'monitors')), before, 'evidence, incidents, approvals, signing key and audit are untouched');
    assert.equal(store.monitor('configured-api')?.source, 'config');
    assert.ok(store.monitorsByMode('sample').length > 0 && store.monitorsByMode('sample').every(m => m.source === 'sample'));
    assert.equal(store.monitor('configured-api')?.paused ?? false, false);
    // The upgraded database is fully usable: a UI monitor can be created and a heartbeat accepted.
    const job = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000 }, { actor: 'op', now: T0 + 10, egress: defaultEgress() });
    assert.equal(acceptHeartbeat(store, job.monitor.id, job.credential!, null, T0 + 11).duplicate, false);
});
test('reopening a v3 database is a no-op: nothing is rewritten, no duplicate migration row', t => {
    const path = join(tmp(t), 'v2.db');
    makeV2(path);
    new Store(path).close();
    let db = raw(path);
    const first = digest(db, [...PRESERVED, 'schema_migrations']);
    db.close();
    for (let n = 0; n < 3; n++) new Store(path).close();
    db = raw(path);
    t.after(() => db.close());
    assert.equal(digest(db, [...PRESERVED, 'schema_migrations']), first);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE version=3').get() as { n: number }).n, 1);
});
test('a failing v3 step rolls back completely, leaves the v2 data untouched, and succeeds on retry once the cause is gone', t => {
    const path = join(tmp(t), 'v2.db');
    makeV2(path);
    let db = new DatabaseSync(path);
    db.exec('CREATE TABLE sessions(unrelated TEXT)'); // a name collision in the middle of the v3 script
    const before = digest(db);
    db.close();
    assert.throws(() => new Store(path), /already exists/);
    db = new DatabaseSync(path);
    assert.equal((db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v, 2, 'the migration is not recorded');
    for (const table of ['heartbeat_credentials', 'heartbeat_signals', 'outbox', 'users']) assert.ok(!names(db, 'table').includes(table), `${table} must not survive a failed migration`);
    assert.equal(digest(db), before);
    db.exec('DROP TABLE sessions');
    db.close();
    const store = new Store(path);
    t.after(() => store.close());
    assert.equal(store.monitor('configured-api')?.source, 'config');
});
test('an older build refuses a database from a newer schema instead of running against it', async t => {
    const path = join(tmp(t), 'future.db');
    new Store(path).close();
    const db = new DatabaseSync(path);
    db.prepare('INSERT INTO schema_migrations VALUES(4, ?)').run(T0);
    const before = digest(db);
    db.close();
    assert.throws(() => new Store(path), /newer than this build supports \(3\)/);
    const check = new DatabaseSync(path);
    t.after(() => check.close());
    assert.equal(digest(check), before);
    await assert.rejects(() => backupFile(path, join(path + '.bak')), /Unsupported source schema/);
});
test('rollback path: a backup taken before the upgrade restores to a new file, and the new build upgrades it again', async t => {
    const dir = tmp(t), path = join(dir, 'live.db');
    makeV2(path);
    const snapshot = join(dir, 'pre-upgrade.db');
    await backupFile(path, snapshot);
    const live = new Store(path); // the upgrade
    createMonitor(live, { name: 'Added after upgrade', kind: 'heartbeat', intervalMs: 60_000 }, { actor: 'op', now: T0 + 1, egress: defaultEgress() });
    live.close();
    const restored = join(dir, 'restored.db');
    restoreFile(snapshot, restored);
    let db = raw(restored);
    assert.equal((db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v, 2, 'the restored file is the pre-upgrade state');
    assert.ok(!(db.prepare('SELECT data FROM monitors').all() as { data: string }[]).some(r => r.data.includes('Added after upgrade')));
    db.close();
    const again = new Store(restored);
    t.after(() => again.close());
    assert.equal(again.monitor('configured-api')?.source, 'config');
});
test('backup and restore of a v3 database preserve credentials digests, outbox, users and sessions, and never the raw token', async t => {
    const dir = tmp(t), path = join(dir, 'live.db');
    const store = new Store(path);
    const job = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, { actor: 'op', now: T0, egress: defaultEgress() });
    store.putMonitor(newMonitor({ id: 'configured-api', name: 'API', kind: 'http', target: 'https://example.org', source: 'config' }));
    for (const n of [1, 2]) recordObservation(store, { id: `o${n}`, monitorId: 'configured-api', at: T0 + n, outcome: 'failing', message: 'x', latencyMs: null, statusCode: 503, daysRemaining: null, source: 'f', mode: 'configured' });
    store.db.prepare("INSERT INTO users(username,role,password_hash,created_at) VALUES('alice','operator','scrypt$x',?)").run(T0);
    store.db.prepare("INSERT INTO sessions VALUES('digest','alice',?,?,?)").run(T0, T0 + 1000, T0);
    const snapshot = join(dir, 'b.db'), target = join(dir, 'r.db');
    await backupFile(path, snapshot); // online backup of a live WAL database, store still open
    store.close();
    restoreFile(snapshot, target);
    const restored = new Store(target);
    t.after(() => restored.close());
    assert.equal(acceptHeartbeat(restored, job.monitor.id, job.credential!, 'after-restore', T0 + 5).duplicate, false, 'the restored digest still verifies the original token');
    assert.equal((restored.db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n, 1);
    assert.equal((restored.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n, 1);
    const bytes = JSON.stringify(restored.db.prepare('SELECT * FROM heartbeat_credentials').all());
    assert.ok(!bytes.includes(job.credential!));
});
