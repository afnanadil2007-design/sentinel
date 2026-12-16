import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { archiveMonitor, createMonitor, defaultEgress, guardedProbe, MAX_LIVE_MONITORS, pauseMonitor, resumeMonitor, takeOver, updateMonitor, validateTarget, type EgressPolicy } from '../src/monitors.js';
import { loadMonitors, reconcileMonitors } from '../src/config.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { Agent } from '../src/agent.js';
import { Scheduler } from '../src/scheduler.js';
import { acceptHeartbeat } from '../src/heartbeat.js';
import { Fault, type Incident } from '../src/types.js';

const T0 = 2_000_000_000_000;
const egress = defaultEgress();
const ctx = (now = T0, policy: EgressPolicy = egress) => ({ actor: 'test-operator', now, egress: policy });
const status = (fn: () => unknown) => { try { fn(); return 0; } catch (error) { return error instanceof Fault ? error.status : -1; } };
const fail = (store: Store, monitorId: string, key: string, at: number): Incident | undefined => recordObservation(store, { id: key, monitorId, at, outcome: 'failing', message: `Synthetic ${key}`, latencyMs: null, statusCode: 503, daysRemaining: null, source: 'test fixture', mode: 'configured' });
function openIncident(store: Store, monitorId: string, at = T0) {
    fail(store, monitorId, `${monitorId}-a`, at);
    return fail(store, monitorId, `${monitorId}-b`, at + 1)!;
}
test('creation validates kinds, bounds and unknown fields, and returns the heartbeat credential once', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    assert.equal(status(() => createMonitor(store, { name: 'A', kind: 'ssh', target: 'https://example.org' }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'A', kind: 'http', target: 'https://example.org', intervalMs: 9999 }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'A', kind: 'http', target: 'https://example.org', intervalMs: 86_400_001 }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'A', kind: 'http', target: 'https://example.org', graceMs: 5000 }, ctx())), 400, 'a field that does not belong to the kind is rejected');
    assert.equal(status(() => createMonitor(store, { name: 'A', kind: 'http', target: 'https://example.org', admin: true }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: '', kind: 'http', target: 'https://example.org' }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'x'.repeat(101), kind: 'http', target: 'https://example.org' }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 29_999 }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 9_999 }, ctx())), 400);
    assert.equal(status(() => createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 31 * 86_400_000 + 1 }, ctx())), 400);
    const http = createMonitor(store, { name: 'Public site', kind: 'http', target: 'https://www.iana.org/' }, ctx());
    assert.equal(http.credential, null);
    assert.equal(http.monitor.source, 'ui');
    assert.match(http.monitor.id, /^ui-public-site-[a-z0-9]{6}$/);
    const job = createMonitor(store, { name: 'Weekly ETL', kind: 'heartbeat', intervalMs: 7 * 86_400_000, graceMs: 3_600_000 }, ctx());
    assert.match(job.credential!, /^shb_/);
    assert.equal(job.monitor.status, 'unknown');
    assert.equal(store.monitor(job.monitor.id)?.lastSignalAt ?? null, null);
    assert.equal(status(() => createMonitor(store, { name: 'public SITE', kind: 'http', target: 'https://example.org' }, ctx())), 409, 'names are unique case-insensitively among live monitors');
});
test('targets: private, metadata, encoded, credentialed, fragment, scheme, port and allow-list rules', () => {
    const refuse = ['http://127.0.0.1/', 'http://localhost/', 'https://printer.local/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[::ffff:169.254.169.254]/',
        'http://2852039166/', 'http://0xa9fea9fe/', 'http://0251.0376.0251.0376/', 'http://[fd00::1]/', 'https://user:pw@example.org/', 'https://example.org/#frag', 'ftp://example.org/', 'file:///etc/passwd', 'gopher://example.org/',
        'https://example.org:22/', 'https://example.org:6379/', 'http://metadata.internal/', 'javascript:alert(1)', 'https://' + 'a'.repeat(600) + '.example'];
    for (const target of refuse)
        assert.throws(() => validateTarget('http', target, egress), (e: unknown) => e instanceof Fault && e.status === 400, target.slice(0, 60));
    assert.equal(validateTarget('http', 'https://example.org:8443/health', egress), 'https://example.org:8443/health');
    assert.throws(() => validateTarget('tls', 'http://example.org', egress), Fault, 'TLS needs https');
    const listed: EgressPolicy = { allowedHosts: ['example.org', '*.example.net'], allowedPorts: new Set([443]) };
    assert.doesNotThrow(() => validateTarget('http', 'https://example.org', listed));
    assert.doesNotThrow(() => validateTarget('http', 'https://api.example.net/health', listed));
    assert.throws(() => validateTarget('http', 'https://example.net', listed), /allow-list/, 'a wildcard does not match its bare apex');
    assert.throws(() => validateTarget('http', 'https://evil-example.org', listed), /allow-list/);
    assert.throws(() => validateTarget('http', 'http://example.org', listed), /Port 80/);
});
test('editing: a rename or HTTP interval keeps the revision; a target change needs confirmation when an incident is open, then supersedes it', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const { monitor } = createMonitor(store, { name: 'Site', kind: 'http', target: 'https://example.org' }, ctx());
    const renamed = updateMonitor(store, monitor.id, { name: 'Site (prod)', intervalMs: 30_000 }, { ...ctx(T0 + 1), confirm: false });
    assert.equal(renamed.revision, monitor.revision);
    const incident = openIncident(store, monitor.id, T0 + 2);
    const refused = (() => { try { updateMonitor(store, monitor.id, { target: 'https://example.net' }, { ...ctx(T0 + 3), confirm: false }); return null; } catch (e) { return e as Fault; } })();
    assert.equal(refused?.status, 409);
    assert.deepEqual(refused?.details, { needsConfirmation: true, supersedes: [incident.id] });
    assert.equal(store.incident(incident.id)?.state, 'open', 'nothing changed without confirmation');
    const proposal = new Agent(store, () => T0 + 4).propose(incident.id, 'op');
    const changed = updateMonitor(store, monitor.id, { target: 'https://example.net' }, { ...ctx(T0 + 5), confirm: true });
    assert.notEqual(changed.revision, monitor.revision);
    assert.equal(store.incident(incident.id)?.state, 'superseded');
    assert.equal(store.proposal(proposal.id)?.state, 'invalidated');
    assert.equal(changed.status, 'unknown');
    assert.equal(store.list<Incident>('incidents').filter(i => i.state !== 'superseded').length, 0, 'no recovery is inferred and no new incident appears');
    assert.equal(store.monitor(monitor.id)?.failureStreak, 0);
    assert.equal(status(() => updateMonitor(store, monitor.id, { kind: 'tls' }, { ...ctx(T0 + 6), confirm: true })), 400, 'kind cannot change');
});
test('editing a heartbeat interval or grace is semantic; its description is not', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const { monitor } = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000 }, ctx());
    assert.equal(updateMonitor(store, monitor.id, { target: 'Nightly backup of the notes volume' }, { ...ctx(T0 + 1), confirm: false }).revision, monitor.revision);
    const next = updateMonitor(store, monitor.id, { intervalMs: 120_000 }, { ...ctx(T0 + 2), confirm: false });
    assert.notEqual(next.revision, monitor.revision);
    assert.equal(next.activatedAt, T0 + 2);
});
test('pause invalidates responses and resume starts from unknown without fabricating health', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const { monitor } = createMonitor(store, { name: 'Site', kind: 'http', target: 'https://example.org' }, ctx());
    const incident = openIncident(store, monitor.id, T0);
    const proposal = new Agent(store, () => T0 + 5).propose(incident.id, 'op');
    pauseMonitor(store, monitor.id, ctx(T0 + 10));
    assert.equal(store.proposal(proposal.id)?.state, 'invalidated');
    assert.equal(store.claimDue(T0 + 100_000).length, 0, 'paused monitors are not scheduled');
    assert.equal(status(() => recordObservation(store, { id: 'late', monitorId: monitor.id, at: T0 + 20, outcome: 'healthy', message: 'late probe', latencyMs: 1, statusCode: 200, daysRemaining: null, source: 't', mode: 'configured' })), 0);
    assert.equal(store.incident(incident.id)?.state, 'open', 'a late result for a paused monitor does not recover the incident');
    resumeMonitor(store, monitor.id, ctx(T0 + 30));
    const resumed = store.monitor(monitor.id)!;
    assert.equal(resumed.status, 'unknown');
    assert.equal(resumed.failureStreak + resumed.successStreak, 0);
    assert.equal(store.claimDue(T0 + 31).length, 1, 'scheduled again immediately');
});
test('archive keeps history, ends the episode without recovery, revokes the credential and frees the name', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const job = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, ctx());
    acceptHeartbeat(store, job.monitor.id, job.credential!, null, T0 + 1);
    const site = createMonitor(store, { name: 'Site', kind: 'http', target: 'https://example.org' }, ctx());
    const incident = openIncident(store, site.monitor.id);
    archiveMonitor(store, site.monitor.id, ctx(T0 + 10));
    archiveMonitor(store, job.monitor.id, ctx(T0 + 11));
    assert.equal(store.incident(incident.id)?.state, 'removed');
    assert.equal(store.incidentObservations(store.incident(incident.id)!).length, 2, 'evidence is still readable');
    assert.equal(store.observations(job.monitor.id).length, 1);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM heartbeat_credentials').get()?.n, 0);
    assert.equal(store.claimDue(T0 + 10 ** 9).length, 0);
    assert.equal(status(() => pauseMonitor(store, site.monitor.id, ctx(T0 + 12))), 409);
    assert.doesNotThrow(() => createMonitor(store, { name: 'Site', kind: 'http', target: 'https://example.org' }, ctx(T0 + 13)), 'an archived name can be reused');
});
test('at most 50 live monitors; archiving frees a slot', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const ids: string[] = [];
    for (let n = 0; n < MAX_LIVE_MONITORS; n++)
        ids.push(createMonitor(store, { name: `Monitor ${n}`, kind: 'heartbeat', intervalMs: 60_000 }, ctx()).monitor.id);
    assert.equal(status(() => createMonitor(store, { name: 'One too many', kind: 'heartbeat', intervalMs: 60_000 }, ctx())), 409);
    archiveMonitor(store, ids[0]!, ctx(T0 + 1));
    assert.equal(status(() => createMonitor(store, { name: 'One too many', kind: 'heartbeat', intervalMs: 60_000 }, ctx())), 0);
});
test('UI-created monitors persist across a process restart and keep their schedule and credential', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-mon-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'm.db');
    let store = new Store(path);
    const job = createMonitor(store, { name: 'Job', kind: 'heartbeat', intervalMs: 60_000, graceMs: 10_000 }, ctx());
    createMonitor(store, { name: 'Site', kind: 'http', target: 'https://example.org' }, ctx());
    store.close();
    store = new Store(path);
    t.after(() => store.close());
    assert.equal(store.monitorsByMode('configured').length, 2);
    assert.doesNotThrow(() => acceptHeartbeat(store, job.monitor.id, job.credential!, null, T0 + 1000));
    assert.equal(store.claimDue(T0 + 1).filter(c => c.monitor.name === 'Site').length, 1);
});
test('ownership: reconciliation never changes, disables or duplicates UI-owned monitors; take-over moves a config monitor to the UI', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const fromUi = createMonitor(store, { name: 'UI site', kind: 'http', target: 'https://example.org' }, ctx());
    const file = newMonitor({ id: 'configured-api', name: 'Config API', kind: 'http', target: 'https://example.net', source: 'config' });
    reconcileMonitors(store, [file], T0);
    assert.equal(store.monitor('configured-api')?.source, 'config');
    // The file does not mention the UI monitor, and its absence must not disable it.
    assert.equal(store.monitor(fromUi.monitor.id)?.enabled, true);
    assert.equal(status(() => updateMonitor(store, 'configured-api', { name: 'Renamed' }, { ...ctx(T0 + 1), confirm: false })), 409, 'config-owned monitors are read-only in the UI');
    assert.equal(status(() => archiveMonitor(store, 'configured-api', ctx(T0 + 1))), 409);
    takeOver(store, 'configured-api', ctx(T0 + 2));
    assert.equal(store.monitor('configured-api')?.source, 'ui');
    updateMonitor(store, 'configured-api', { name: 'Renamed in UI' }, { ...ctx(T0 + 3), confirm: false });
    // The file still lists the old entry with different values: it is ignored and audited, never applied.
    reconcileMonitors(store, [{ ...file, name: 'Config API (file)', target: 'https://other.example.net' }], T0 + 4);
    assert.equal(store.monitor('configured-api')?.name, 'Renamed in UI');
    assert.equal(store.monitor('configured-api')?.target, 'https://example.net');
    assert.ok(store.audits('configured-api').some(a => a.kind === 'config.skipped'));
    // Dropping the entry from the file does nothing to a monitor that moved to the UI.
    reconcileMonitors(store, [], T0 + 5);
    assert.equal(store.monitor('configured-api')?.enabled, true);
    assert.equal(store.monitorsByMode('configured').filter(m => m.id === 'configured-api').length, 1);
});
test('config reconciliation preserves runtime state across restarts and pauses survive it', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const def = newMonitor({ id: 'configured-api', name: 'API', kind: 'http', target: 'https://example.org', source: 'config' });
    reconcileMonitors(store, [def], T0);
    const revision = store.monitor('configured-api')!.revision;
    pauseMonitor(store, 'configured-api', ctx(T0 + 1));
    reconcileMonitors(store, [{ ...def, name: 'API v2', intervalMs: 30_000 }], T0 + 2);
    const after = store.monitor('configured-api')!;
    assert.equal(after.revision, revision, 'a restart with an unchanged target keeps the revision');
    assert.equal(after.paused, true);
    assert.equal(after.name, 'API v2');
    assert.equal(after.intervalMs, 30_000);
});
test('config files: heartbeat entries, duplicate ids, private targets and the 20 monitor cap', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-cfg-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const write = (body: unknown) => { const p = join(dir, `c${Math.random()}.json`); writeFileSync(p, JSON.stringify(body)); return p; };
    const [job] = loadMonitors(write({ monitors: [{ id: 'nightly', name: 'Nightly', kind: 'heartbeat', intervalMs: 3_600_000 }] }));
    assert.equal(job!.id, 'configured-nightly');
    assert.equal(job!.graceMs, 720_000);
    assert.throws(() => loadMonitors(write({ monitors: [{ id: 'bad id!', name: 'x', kind: 'heartbeat', intervalMs: 60_000 }] })), /Heartbeat monitor IDs/);
    assert.throws(() => loadMonitors(write({ monitors: [{ id: 'a', name: 'x', kind: 'http', target: 'http://127.0.0.1:8080' }] })), /Private/);
    assert.equal(loadMonitors(write({ monitors: [{ id: 'a', name: 'x', kind: 'http', target: 'https://example.org:9443/x' }] }))[0]!.target, 'https://example.org:9443/x', 'config files may use any port');
    assert.throws(() => loadMonitors(write({ monitors: Array.from({ length: 21 }, (_, n) => ({ id: String(n), name: 'x', kind: 'http', target: 'https://example.org' })) })), /at most 20/);
    assert.throws(() => reconcileMonitors(new Store(':memory:'), [job!, job!]), /unique/);
    assert.throws(() => loadMonitors(write({ monitors: [{ id: 'a', name: 'x', kind: 'http', target: 'https://example.org' }] }), { allowedHosts: ['example.net'], allowedPorts: new Set([443]) }), /allow-list/);
});
test('config files: a TLS monitor warns at the number of days the file asks for', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-cfg-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const load = (extra: object) => {
        const p = join(dir, 'monitors.json');
        writeFileSync(p, JSON.stringify({ monitors: [{ id: 'cert', name: 'Cert', kind: 'tls', target: 'https://example.org', ...extra }] }));
        return loadMonitors(p)[0]!;
    };
    assert.equal(load({ warnDays: 30 }).warnDays, 30);
    assert.equal(load({}).warnDays, 14, 'the default is unchanged');
    for (const bad of [0, 91, 7.5, '7', null])
        assert.throws(() => load({ warnDays: bad }), /Warning threshold/, JSON.stringify(bad));
    const store = new Store(':memory:');
    t.after(() => store.close());
    reconcileMonitors(store, [load({ warnDays: 30 })], T0);
    assert.equal(store.monitor('configured-cert')?.warnDays, 30);
    reconcileMonitors(store, [load({ warnDays: 7 })], T0 + 1);
    assert.equal(store.monitor('configured-cert')?.warnDays, 7, 'editing the file takes effect on an existing monitor');
});
test('sample and live data stay isolated in queries', t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    store.putMonitor(newMonitor({ id: 'sample-x', name: 'S', kind: 'http', target: 'https://s.example', mode: 'sample', source: 'sample' }));
    createMonitor(store, { name: 'Live', kind: 'http', target: 'https://example.org' }, ctx());
    assert.deepEqual(store.monitorsByMode('sample').map(m => m.id), ['sample-x']);
    assert.equal(store.monitorsByMode('configured').length, 1);
    assert.equal(store.claimDue(T0 + 10 ** 9).every(c => c.monitor.mode === 'configured'), true);
});

test('the egress policy is re-applied at probe time: tightening it stops stored monitors without sending a request', async t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const ui = createMonitor(store, { name: 'UI site', kind: 'http', target: 'https://example.org' }, ctx()).monitor;
    reconcileMonitors(store, [newMonitor({ id: 'configured-odd-port', name: 'Config odd port', kind: 'http', target: 'https://example.net:9443/h', source: 'config' })], T0);
    const hits: string[] = [];
    const spy = (async (monitor: { id: string; target: string }, now?: number) => {
        hits.push(monitor.id);
        return { id: `spy-${hits.length}`, monitorId: monitor.id, at: now ?? 0, outcome: 'healthy', message: 'ok', latencyMs: 1, statusCode: 200, daysRemaining: null, source: monitor.target, mode: 'configured' };
    }) as unknown as Parameters<typeof guardedProbe>[1];
    // Permissive policy: both are probed, and the config monitor's non-default port is accepted.
    await new Scheduler(store, guardedProbe(defaultEgress(), spy), () => T0 + 1).tick();
    assert.deepEqual(hits.sort(), [ui.id, 'configured-odd-port'].sort());
    // Tighten to a different host: the UI monitor and the config monitor (host list still applies) are both refused.
    hits.length = 0;
    const tight: EgressPolicy = { allowedHosts: ['allowed.example'], allowedPorts: new Set([443]) };
    await new Scheduler(store, guardedProbe(tight, spy), () => T0 + 1_000_000).tick();
    assert.deepEqual(hits, [], 'no probe function and so no network request was made');
    const latest = store.observations(ui.id)[0]!;
    assert.equal(latest.outcome, 'unknown');
    assert.match(latest.message, /not permitted by the current egress policy/);
    assert.equal(store.monitor(ui.id)?.status, 'unknown', 'a refused target is never healthy, and opens nothing');
    assert.equal(store.list('incidents').length, 0);
    // Ports: a config monitor may use any port, a UI monitor may not once the port list excludes it.
    hits.length = 0;
    const portsOnly: EgressPolicy = { allowedHosts: null, allowedPorts: new Set([443]) };
    await new Scheduler(store, guardedProbe(portsOnly, spy), () => T0 + 2_000_000).tick();
    assert.deepEqual(hits.sort(), [ui.id, 'configured-odd-port'].sort(), 'port 443 for the UI monitor and the config exemption for the odd port');
});
