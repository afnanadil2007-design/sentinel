import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Agent } from '../src/agent.js';
import { reconcileMonitors } from '../src/config.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import type { Incident, Observation, Proposal } from '../src/types.js';
test('v1 migrates transactionally without inventing historical targets or episodes; reopening is idempotent', t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-v1-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'fixture.db');
    const db = new DatabaseSync(path);
    db.exec(readFileSync('test/fixtures/v1-schema.sql', 'utf8'));
    const monitor = { ...newMonitor({ id: 'configured-api', name: 'API', kind: 'http', target: 'https://latest.example' }), revision: undefined };
    db.prepare('INSERT INTO monitors VALUES(?,?,?,?)').run(monitor.id, JSON.stringify(monitor), 0, 0);
    const oldObservation = { id: 'legacy-o', monitorId: monitor.id, at: 100, outcome: 'failing', message: 'Original symptom', source: 'old source', mode: 'configured' };
    db.prepare('INSERT INTO observations VALUES(?,?,?,?)').run(oldObservation.id, monitor.id, 100, JSON.stringify(oldObservation));
    const oldIncident = { id: 'legacy-i', monitorId: monitor.id, state: 'open', title: 'Original incident', mode: 'configured', createdAt: 100, updatedAt: 100, note: null };
    db.prepare('INSERT INTO incidents VALUES(?,?,?,?)').run(oldIncident.id, monitor.id, 'open', JSON.stringify(oldIncident));
    const oldProposal = { id: 'legacy-p', incidentId: oldIncident.id, state: 'approved', evidenceIds: ['legacy-o'], rationale: 'Original rationale' };
    db.prepare('INSERT INTO proposals VALUES(?,?,?,?)').run(oldProposal.id, oldIncident.id, 'approved', JSON.stringify(oldProposal));
    db.prepare('INSERT INTO controls VALUES(?,?)').run('signing-key', 'synthetic-migration-key');
    db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?)').run('legacy-approval', oldProposal.id, 'old-binding', 'old-token-hash', 1000, null, 'test-operator');
    db.prepare('INSERT INTO audit(at,actor,kind,target,detail) VALUES(?,?,?,?,?)').run(100, 'fixture', 'incident.opened', oldIncident.id, 'Original audit');
    db.close();
    let store = new Store(path);
    const incident = store.incident(oldIncident.id)!;
    assert.equal(incident.provenance, 'legacy-ambiguous');
    assert.equal(incident.revision, null);
    assert.equal(incident.monitorSnapshot, null);
    assert.equal(incident.state, 'superseded');
    assert.deepEqual(new Agent(store).read({ incidentId: incident.id }).evidence, []);
    assert.equal(store.observation(oldObservation.id)?.target, null);
    assert.equal(store.observation(oldObservation.id)?.message, 'Original symptom');
    assert.equal(store.proposal(oldProposal.id)?.state, 'invalidated');
    assert.equal(store.proposal(oldProposal.id)?.snapshot, null);
    assert.equal(store.control('signing-key'), 'synthetic-migration-key');
    assert.equal(store.audits(oldIncident.id)[0]?.detail, 'Original audit');
    const revision = store.monitor(monitor.id)!.revision;
    store.close();
    store = new Store(path);
    t.after(() => store.close());
    assert.equal(store.monitor(monitor.id)!.revision, revision);
    reconcileMonitors(store, [newMonitor({ id: monitor.id, name: monitor.name, kind: monitor.kind, target: monitor.target })]);
    for (const n of [1, 2])
        recordObservation(store, {
            id: `new-${n}`, monitorId: monitor.id, at: 200 + n, outcome: 'failing', message: 'New verified symptom',
            latencyMs: null, statusCode: 503, daysRemaining: null, source: 'fixture', mode: 'configured',
        });
    const next = store.list<Incident>('incidents').find(i => i.id !== oldIncident.id)!;
    assert.deepEqual(new Agent(store, () => 202).propose(next.id, 'operator').evidenceIds, ['new-2', 'new-1']);
    assert.equal(store.list<Observation>('observations').length, 3);
    assert.equal(store.list<Proposal>('proposals').length, 2);
});
