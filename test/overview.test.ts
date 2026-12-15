import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { buildOverview, monitorState, BUCKET_MS, BUCKETS } from '../src/overview.js';
import { createMonitor, defaultEgress, pauseMonitor, updateMonitor } from '../src/monitors.js';
import { acceptHeartbeat } from '../src/heartbeat.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { seedSamples } from '../src/seed.js';
import { Scheduler } from '../src/scheduler.js';
import type { Observation } from '../src/types.js';

const T0 = Math.floor(2_000_000_000_000 / BUCKET_MS) * BUCKET_MS + 30 * 60_000;
const ctx = { lastTick: T0, startedAt: T0 - 600_000, telegramConfigured: false };
const e = (now = T0) => ({ actor: 'test', now, egress: defaultEgress() });
const obs = (monitorId: string, outcome: Observation['outcome'], at: number, latencyMs: number | null = 20): Observation => ({ id: `${monitorId}-${at}-${outcome}-${Math.random()}`, monitorId, at, outcome, message: outcome, latencyMs, statusCode: null, daysRemaining: null, source: 't', mode: 'configured', provenance: 'verified' });
function http(store: Store, name: string, now = T0 - 3 * BUCKET_MS) {
    return createMonitor(store, { name, kind: 'http', target: 'https://example.org' }, e(now)).monitor;
}
test('state precedence is exclusive: archived, paused, failing/overdue, stale, pending, healthy', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const m = newMonitor({ id: 'm', name: 'M', kind: 'http', target: 'https://example.org', intervalMs: 60_000, timeoutMs: 5000, status: 'healthy', lastChecked: T0 - 1000, source: 'config' });
    assert.equal(monitorState(m, T0), 'healthy');
    assert.equal(monitorState({ ...m, lastChecked: T0 - (3 * 60_000 + 5000 + 30_000) - 1 }, T0), 'stale', 'no result for three intervals plus timeout is stale, never green');
    assert.equal(monitorState({ ...m, lastChecked: null, status: 'unknown' }, T0), 'pending');
    assert.equal(monitorState({ ...m, status: 'unknown' }, T0), 'unknown');
    assert.equal(monitorState({ ...m, status: 'failing', paused: true }, T0), 'paused', 'paused wins over failing');
    assert.equal(monitorState({ ...m, status: 'failing', archived: true, enabled: false }, T0), 'archived');
    assert.equal(monitorState({ ...m, status: 'failing' }, T0), 'failing');
    assert.equal(monitorState({ ...m, pausedUntil: T0 + 1 }, T0), 'paused', 'an approved timed pause counts as paused');
});
test('counts partition the enabled monitors; every denominator is stated and unknown is never healthy', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const a = http(store, 'A'), b = http(store, 'B'), c = http(store, 'C'), d = http(store, 'D');
    const job = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, e(T0 - 3 * BUCKET_MS));
    recordObservation(store, obs(a.id, 'healthy', T0 - 1000));
    recordObservation(store, obs(b.id, 'failing', T0 - 2000));
    recordObservation(store, obs(b.id, 'failing', T0 - 1000));
    recordObservation(store, obs(c.id, 'unknown', T0 - 1000));
    pauseMonitor(store, d.id, e(T0 - 500));
    const overview = buildOverview(store, 'configured', T0, ctx);
    const by = Object.fromEntries(overview.monitors.map(m => [m.name, m.state]));
    assert.deepEqual(by, { A: 'healthy', B: 'failing', C: 'unknown', D: 'paused', Job: 'overdue' });
    assert.deepEqual(overview.counts, { enabled: 5, healthy: 1, failing: 2, unknown: 1, paused: 1, archived: 0 });
    assert.equal(overview.counts.healthy + overview.counts.failing + overview.counts.unknown + overview.counts.paused, overview.counts.enabled);
    assert.equal(overview.incidents.active, 1 + 0, 'the failing HTTP monitor opened one incident; the overdue heartbeat has not been observed by the scheduler yet');
    assert.equal(job.credential?.startsWith('shb_'), true);
});
test('the 24 hour strip distinguishes healthy, failing, unknown and no data, and never interpolates gaps as healthy', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const m = http(store, 'Site', T0 - 30 * BUCKET_MS);
    const start = Math.floor(T0 / BUCKET_MS) * BUCKET_MS - (BUCKETS - 1) * BUCKET_MS;
    const put = (bucket: number, outcome: Observation['outcome'], n = 1) => { for (let i = 0; i < n; i++) store.observe({ ...obs(m.id, outcome, start + bucket * BUCKET_MS + 1000 * (i + 1)), revision: m.revision }); };
    put(0, 'healthy', 3); put(1, 'failing'); put(2, 'unknown', 2); put(3, 'healthy', 2); put(3, 'failing'); put(5, 'healthy');
    store.observe({ ...obs(m.id, 'failing', start - 1000), revision: m.revision }); // older than the window
    const row = buildOverview(store, 'configured', T0, ctx).monitors[0]!;
    assert.equal(row.strip.length, 24);
    assert.deepEqual(row.strip.slice(0, 7), ['healthy', 'failing', 'unknown', 'failing', 'none', 'healthy', 'none']);
    assert.equal(row.strip.at(-1), 'none', 'a quiet current hour is no data, not healthy');
    // healthy 3+2+1 = 6, failing 1+1 = 2; the two unknowns and the out-of-window failure are not counted.
    assert.equal(row.measured24h, 8, 'unknown observations are excluded from the denominator');
    assert.equal(row.uptime24h, 75);
    store.observe({ ...obs(m.id, 'failing', start + 10 * BUCKET_MS + 1000), revision: m.revision, provenance: 'legacy-ambiguous' });
    assert.equal(buildOverview(store, 'configured', T0, ctx).monitors[0]!.strip[10], 'none', 'legacy-ambiguous observations never colour the strip');
});
test('uptime is null with no measured checks and never reported for synthetic samples', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const quiet = http(store, 'Quiet');
    store.observe(obs(quiet.id, 'unknown', T0 - 1000));
    assert.equal(buildOverview(store, 'configured', T0, ctx).monitors[0]!.uptime24h, null);
    seedSamples(store, T0);
    const sample = buildOverview(store, 'sample', T0, ctx);
    assert.ok(sample.monitors.length === 4 && sample.monitors.every(m => m.uptime24h === null), 'fiction never produces an availability figure');
    assert.ok(sample.monitors.every(m => m.state !== 'stale'), 'fixtures do not go stale');
    assert.equal(buildOverview(store, 'configured', T0, ctx).monitors.some(m => m.id.startsWith('sample-')), false);
});
test('heartbeat rows expose the deadline, the last signal and a credential flag, never the credential', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const job = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, e(T0 - 1_000_000));
    assert.equal(buildOverview(store, 'configured', T0 - 990_000, ctx).monitors[0]!.state, 'pending');
    acceptHeartbeat(store, job.monitor.id, job.credential!, null, T0 - 20_000);
    const row = buildOverview(store, 'configured', T0, ctx).monitors[0]!;
    assert.equal(row.state, 'healthy');
    assert.equal(row.lastSignalAt, T0 - 20_000);
    assert.equal(row.nextExpectedAt, T0 - 20_000 + 70_000);
    assert.equal(row.hasCredential, true);
    assert.ok(!JSON.stringify(row).includes(job.credential!));
    assert.equal(row.lastLatencyMs, null, 'latency is shown only when it was measured');
});
test('worker freshness is reported honestly: starting, ok, then stale after a minute without a cycle', async t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    assert.equal(buildOverview(store, 'configured', T0, { ...ctx, lastTick: null, startedAt: T0 - 1000 }).worker.state, 'starting');
    assert.equal(buildOverview(store, 'configured', T0, { ...ctx, lastTick: null, startedAt: T0 - 20_000 }).worker.state, 'stale');
    assert.equal(buildOverview(store, 'configured', T0, { ...ctx, lastTick: T0 - 59_000 }).worker.state, 'ok');
    assert.equal(buildOverview(store, 'configured', T0, { ...ctx, lastTick: T0 - 61_000 }).worker.state, 'stale');
    let now = T0;
    const scheduler = new Scheduler(store, undefined, () => now);
    assert.equal(scheduler.lastTick, null);
    await scheduler.tick();
    assert.equal(scheduler.lastTick, T0);
});
test('queries stay bounded: workspace history is capped, audit pages by cursor, retention keeps evidence and audit', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const m = http(store, 'Site', T0 - 40 * 86_400_000);
    for (let n = 0; n < 150; n++) store.audit('t', 'noise', 'system', `entry ${n}`, T0 + n);
    const page1 = store.audits(undefined, undefined, 50), page2 = store.audits(undefined, page1.at(-1)!.sequence, 50);
    assert.equal(page1.length, 50);
    assert.ok(page1.at(-1)!.sequence > page2[0]!.sequence, 'cursor pages never overlap');
    assert.equal(store.audits(undefined, undefined, 10_000).length <= 200, true);
    // Old noise is pruned; observations that belong to an incident episode and all audit rows survive.
    recordObservation(store, obs(m.id, 'failing', T0 - 35 * 86_400_000));
    const incident = recordObservation(store, obs(m.id, 'failing', T0 - 35 * 86_400_000 + 1000))!;
    store.observe(obs(m.id, 'healthy', T0 - 33 * 86_400_000));
    store.observe(obs(m.id, 'healthy', T0 - 1000));
    const auditBefore = store.db.prepare('SELECT COUNT(*) AS n FROM audit').get()!.n as number;
    const removed = store.prune(T0, 30 * 86_400_000);
    assert.equal(removed.observations, 1);
    assert.equal(store.incidentObservations(incident).length, 2);
    assert.ok(store.observations(m.id).some(o => o.at === T0 - 1000));
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM audit').get()!.n, auditBefore);
});

test('after a semantic edit the strip and availability describe only the new configuration', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const m = http(store, 'Site', T0 - 30 * BUCKET_MS);
    for (const [n, outcome] of (['failing', 'failing', 'healthy'] as const).entries()) recordObservation(store, obs(m.id, outcome, T0 - 2 * BUCKET_MS + n * 1000));
    let row = buildOverview(store, 'configured', T0, ctx).monitors[0]!;
    assert.equal(row.measured24h, 3);
    updateMonitor(store, m.id, { target: 'https://example.net' }, { actor: 'test', now: T0 - BUCKET_MS, egress: defaultEgress(), confirm: true });
    recordObservation(store, obs(m.id, 'healthy', T0 - 1000));
    row = buildOverview(store, 'configured', T0, ctx).monitors[0]!;
    assert.equal(row.measured24h, 1, 'results for the previous target are not mixed into the new one');
    assert.equal(row.uptime24h, 100);
    assert.equal(row.strip.filter(cell => cell === 'failing').length, 0);
    assert.equal(store.observations(m.id).length, 4, 'the earlier evidence itself is kept');
});
