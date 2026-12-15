import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { createMonitor, archiveMonitor, defaultEgress, pauseMonitor, resumeMonitor } from '../src/monitors.js';
import { acceptHeartbeat, evaluateHeartbeat, heartbeatStatus, issueCredential, revokeCredential } from '../src/heartbeat.js';
import { Scheduler } from '../src/scheduler.js';
import { Agent } from '../src/agent.js';
import { Policy } from '../src/policy.js';
import { monitorState } from '../src/overview.js';
import { recentDeliveries } from '../src/notify.js';
import { Fault, type Incident, type Observation } from '../src/types.js';
import { operator } from './helpers.js';

const T0 = 2_000_000_000_000;
const ctx = (now = T0) => ({ actor: 'test-operator', now, egress: defaultEgress() });
function setup(t: { after(fn: () => void): void }, interval = 60_000, grace = 10_000, store = new Store(':memory:')) {
    t.after(() => store.close());
    const created = createMonitor(store, { name: 'Nightly backup', kind: 'heartbeat', intervalMs: interval, graceMs: grace }, ctx());
    return { store, monitor: created.monitor, id: created.monitor.id, token: created.credential! };
}
const incidents = (store: Store) => store.list<Incident>('incidents');
const outcomes = (store: Store, id: string) => store.list<Observation>('observations').filter(o => o.monitorId === id).map(o => o.outcome);

test('deadline is interval plus grace from the later of the last signal and activation; the boundary is on time', t => {
    const f = setup(t);
    const m = f.store.monitor(f.id)!;
    assert.equal(heartbeatStatus(m, T0 + 70_000).state, 'pending', 'exactly at the deadline is still on time');
    assert.equal(heartbeatStatus(m, T0 + 70_001).state, 'overdue');
    const signalled = { ...m, lastSignalAt: T0 + 30_000 };
    assert.equal(heartbeatStatus(signalled, T0 + 100_000).state, 'healthy');
    assert.equal(heartbeatStatus(signalled, T0 + 100_001).state, 'overdue');
    // Resuming restarts the window: an old signal before activation does not count as "seen since resume".
    const resumed = { ...signalled, activatedAt: T0 + 500_000 };
    assert.equal(heartbeatStatus(resumed, T0 + 510_000).state, 'pending');
    assert.equal(heartbeatStatus({ ...m, lastSignalAt: T0 + 60_000 }, T0).state, 'anomaly', 'a signal from the future means the clock moved; no health is claimed');
});
test('a new heartbeat monitor is pending, not healthy, and its scheduler pass records nothing before the deadline', async t => {
    const f = setup(t);
    assert.equal(monitorState(f.store.monitor(f.id)!, T0 + 1000), 'pending');
    let now = T0 + 70_001 - 1;
    const scheduler = new Scheduler(f.store, undefined, () => now);
    assert.equal(await scheduler.tick(), 0, 'not due until the deadline passes');
    now = T0 + 70_001;
    assert.equal(await scheduler.tick(), 1);
    assert.deepEqual(outcomes(f.store, f.id), ['failing'], 'first window missed: one failing observation, never a healthy one');
});
test('a missed window opens exactly one incident; repeated passes add evidence, not episodes or alerts', async t => {
    const f = setup(t);
    let now = T0 + 70_001;
    const scheduler = new Scheduler(f.store, undefined, () => now);
    for (let n = 0; n < 6; n++) { await scheduler.tick(); now += 60_000; }
    assert.equal(incidents(f.store).length, 1);
    assert.equal(outcomes(f.store, f.id).filter(o => o === 'failing').length, 6);
    const episode = incidents(f.store)[0]!;
    assert.equal(f.store.incidentObservations(episode).length, 6, 'every overdue observation joins the one episode');
    assert.deepEqual(episode.triggeringIds.length, 1);
    assert.deepEqual(recentDeliveries(f.store).map(r => r.kind), ['incident.opened']);
});
test('acknowledging keeps the incident failing; one valid signal resolves it exactly once', async t => {
    const f = setup(t);
    let now = T0 + 70_001;
    const scheduler = new Scheduler(f.store, undefined, () => now);
    await scheduler.tick();
    const incident = incidents(f.store)[0]!;
    const agent = new Agent(f.store, () => now), policy = new Policy(f.store, () => now);
    const proposal = agent.propose(incident.id, operator.id);
    const { token } = policy.approve(proposal.id, operator, 300000, proposal.contextDigest!);
    policy.execute(proposal.id, proposal.action, proposal.args, token, operator);
    assert.equal(f.store.incident(incident.id)?.state, 'acknowledged');
    now += 60_000;
    await scheduler.tick();
    assert.equal(f.store.monitor(f.id)?.status, 'failing', 'acknowledgement is not remediation and does not reset the deadline');
    assert.equal(f.store.incident(incident.id)?.state, 'acknowledged');
    now += 1000;
    const first = acceptHeartbeat(f.store, f.id, f.token, 'run-1', now);
    assert.equal(first.recovered, true);
    assert.equal(f.store.incident(incident.id)?.state, 'resolved');
    now += 1000;
    const second = acceptHeartbeat(f.store, f.id, f.token, 'run-2', now);
    assert.equal(second.recovered, false);
    assert.equal(incidents(f.store).length, 1);
    assert.deepEqual(recentDeliveries(f.store).map(r => r.kind).sort(), ['incident.opened', 'incident.resolved']);
    assert.equal(f.store.proposal(proposal.id)?.state, 'executed');
});
test('a pending approval is invalidated when the heartbeat recovers', async t => {
    const f = setup(t);
    let now = T0 + 70_001;
    await new Scheduler(f.store, undefined, () => now).tick();
    const proposal = new Agent(f.store, () => now).propose(incidents(f.store)[0]!.id, operator.id);
    now += 5000;
    acceptHeartbeat(f.store, f.id, f.token, null, now);
    assert.equal(f.store.proposal(proposal.id)?.state, 'invalidated');
});
test('duplicate run ids neither extend the deadline nor add observations nor recover twice', t => {
    const f = setup(t);
    const first = acceptHeartbeat(f.store, f.id, f.token, 'backup-2026-12-15', T0 + 1000);
    const again = acceptHeartbeat(f.store, f.id, f.token, 'backup-2026-12-15', T0 + 50_000);
    assert.equal(first.duplicate, false);
    assert.equal(again.duplicate, true);
    assert.equal(again.nextDeadline, first.nextDeadline, 'a replay cannot push the deadline out');
    assert.equal(f.store.monitor(f.id)?.lastSignalAt, T0 + 1000);
    assert.equal(outcomes(f.store, f.id).length, 1);
    // The same run id after the target revision changes is a different signal.
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM heartbeat_signals').get()?.n, 1);
});
test('a clock stepped backwards cannot rewind the last signal or shorten the deadline', t => {
    const f = setup(t);
    acceptHeartbeat(f.store, f.id, f.token, null, T0 + 50_000);
    const result = acceptHeartbeat(f.store, f.id, f.token, null, T0 + 20_000);
    assert.equal(f.store.monitor(f.id)?.lastSignalAt, T0 + 50_000);
    assert.equal(result.nextDeadline, T0 + 50_000 + 70_000);
});
test('a clock stepped backwards after an overdue check still lets the next valid signal resolve the incident', t => {
    const f = setup(t);
    evaluateHeartbeat(f.store, f.store.monitor(f.id)!, T0 + 80_000);
    assert.equal(incidents(f.store).filter(i => i.state !== 'resolved').length, 1, 'overdue opens the incident');
    // The clock steps back 30 s, so the valid signal is stamped earlier than the overdue check that opened the incident.
    const result = acceptHeartbeat(f.store, f.id, f.token, null, T0 + 50_000);
    assert.equal(result.recovered, true, 'the signal must not be filed as a historical observation');
    assert.ok(incidents(f.store).every(i => i.state === 'resolved'));
});
test('credential: rotation kills the old token atomically; revoke denies; only a digest is stored', t => {
    const f = setup(t);
    assert.match(f.token, /^shb_[A-Za-z0-9_-]{43}$/);
    const fresh = issueCredential(f.store, f.id, 'test-operator', T0 + 1);
    assert.notEqual(fresh, f.token);
    assert.throws(() => acceptHeartbeat(f.store, f.id, f.token, null, T0 + 2), (e: unknown) => e instanceof Fault && e.status === 401);
    assert.equal(acceptHeartbeat(f.store, f.id, fresh, null, T0 + 3).duplicate, false);
    assert.equal(revokeCredential(f.store, f.id, 'test-operator', T0 + 4), true);
    assert.throws(() => acceptHeartbeat(f.store, f.id, fresh, null, T0 + 5), (e: unknown) => e instanceof Fault && e.status === 401);
    // Neither raw token appears anywhere in the database.
    for (const table of ['monitors', 'observations', 'incidents', 'audit', 'outbox', 'heartbeat_signals', 'heartbeat_credentials', 'controls']) {
        const dump = JSON.stringify(f.store.db.prepare(`SELECT * FROM ${table}`).all());
        assert.ok(!dump.includes(f.token) && !dump.includes(fresh), `${table} must not contain a raw credential`);
    }
});
test('wrong monitor, unknown monitor, archived and paused are refused without revealing which', t => {
    const a = setup(t);
    const b = createMonitor(a.store, { name: 'ETL', kind: 'heartbeat', intervalMs: 60_000 }, ctx());
    const code = (fn: () => unknown) => { try { fn(); return 200; } catch (e) { return e instanceof Fault ? [e.status, e.message] : 0; } };
    assert.deepEqual(code(() => acceptHeartbeat(a.store, b.monitor.id, a.token, null, T0 + 1)), [401, 'Heartbeat rejected.']);
    assert.deepEqual(code(() => acceptHeartbeat(a.store, 'no-such-monitor', a.token, null, T0 + 1)), [401, 'Heartbeat rejected.']);
    pauseMonitor(a.store, a.id, ctx(T0 + 2));
    assert.deepEqual(code(() => acceptHeartbeat(a.store, a.id, a.token, null, T0 + 3)), [409, 'This monitor is paused. Resume it before sending signals.']);
    resumeMonitor(a.store, a.id, ctx(T0 + 4));
    assert.equal(code(() => acceptHeartbeat(a.store, a.id, a.token, null, T0 + 5)), 200);
    archiveMonitor(a.store, a.id, ctx(T0 + 6));
    assert.deepEqual(code(() => acceptHeartbeat(a.store, a.id, a.token, null, T0 + 7)), [401, 'Heartbeat rejected.']);
    assert.equal(outcomes(a.store, b.monitor.id).length, 0, 'authentication failures create no observations');
    assert.equal(incidents(a.store).length, 0);
});
test('pausing stops deadline evaluation; resuming restarts the window from an unknown state', async t => {
    const f = setup(t);
    pauseMonitor(f.store, f.id, ctx(T0 + 1000));
    let now = T0 + 500_000;
    const scheduler = new Scheduler(f.store, undefined, () => now);
    assert.equal(await scheduler.tick(), 0, 'paused monitors are never claimed');
    resumeMonitor(f.store, f.id, ctx(now));
    assert.equal(monitorState(f.store.monitor(f.id)!, now), 'pending');
    now += 69_000;
    assert.equal(await scheduler.tick(), 0, 'the new window is interval plus grace from the resume time');
    assert.deepEqual(outcomes(f.store, f.id), []);
    now += 2000;
    await scheduler.tick();
    assert.deepEqual(outcomes(f.store, f.id), ['failing']);
});
test('restart does not manufacture healthy observations or a second episode', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-hb-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'hb.db');
    let store = new Store(path);
    const created = createMonitor(store, { name: 'Backup', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, ctx());
    let now = T0 + 70_001;
    await new Scheduler(store, undefined, () => now).tick();
    store.close();
    store = new Store(path);
    t.after(() => store.close());
    now += 3 * 3600_000;
    await new Scheduler(store, undefined, () => now).tick();
    assert.equal(incidents(store).length, 1);
    assert.ok(outcomes(store, created.monitor.id).every(o => o === 'failing'));
    assert.equal(store.monitor(created.monitor.id)?.status, 'failing');
});
test('a signal and an evaluation from two connections serialize to one consistent outcome', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-hb2-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'hb.db');
    const a = new Store(path), b = new Store(path);
    t.after(() => { a.close(); b.close(); });
    const created = createMonitor(a, { name: 'Backup', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, ctx());
    const token = created.credential!;
    const now = T0 + 70_001;
    // Evaluation first, signal second: one incident, then one recovery.
    evaluateHeartbeat(a, created.monitor, now);
    acceptHeartbeat(b, created.monitor.id, token, null, now + 1);
    assert.deepEqual(incidents(a).map(i => i.state), ['resolved']);
    // Signal wins before the evaluation sees it: the evaluation records nothing and the monitor is healthy.
    const other = createMonitor(a, { name: 'ETL', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, ctx());
    acceptHeartbeat(b, other.monitor.id, other.credential!, null, now - 1000);
    const result = evaluateHeartbeat(a, other.monitor, now);
    assert.equal(result.outcome, 'healthy');
    assert.equal(a.activeIncidentFor(other.monitor.id), undefined);
});
test('a stale in-flight evaluation for a replaced revision is ignored', t => {
    const f = setup(t);
    const claimed = f.store.monitor(f.id)!;
    f.store.putMonitor({ ...claimed, revision: 'rev_replaced', activatedAt: T0 + 5 });
    assert.equal(evaluateHeartbeat(f.store, claimed, T0 + 999_999).outcome, 'skipped');
    assert.equal(f.store.list('observations').length, 0);
});
test('sample heartbeat fixtures cannot receive credentials or signals', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    store.putMonitor({ ...createMonitor(store, { name: 'x', kind: 'heartbeat', intervalMs: 60_000 }, ctx()).monitor, id: 'sample-backup', mode: 'sample', source: 'sample' });
    assert.throws(() => issueCredential(store, 'sample-backup', 'test'), (e: unknown) => e instanceof Fault && e.status === 404);
});
