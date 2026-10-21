import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent.js';
import { reconcileMonitors } from '../src/config.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { Policy } from '../src/policy.js';
import { Store } from '../src/store.js';
import { Fault, type Incident, type Observation, type Proposal } from '../src/types.js';
import { operator } from './helpers.js';
const now = 2000000000000;
function setup(t: {
    after(fn: () => void): void;
}) {
    const store = new Store(':memory:');
    t.after(() => store.close());
    const monitor = newMonitor({ id: 'configured-api', name: 'API', kind: 'http', target: 'https://a.example' });
    reconcileMonitors(store, [monitor]);
    const observe = (key: string, outcome: Observation['outcome'], at = now) => recordObservation(store, {
        id: key, monitorId: monitor.id, at, outcome, message: `Fixture ${key}`,
        latencyMs: 10, statusCode: outcome === 'healthy' ? 200 : 503,
        daysRemaining: null, source: 'release regression fixture', mode: 'configured',
    });
    observe('a1', 'failing', now - 60000);
    const incident = observe('a2', 'failing')!;
    return { store, monitor, observe, incident, agent: new Agent(store, () => now) };
}
test('target B proposal includes both triggering observations and excludes target A; historical read stays with A', t => {
    const f = setup(t);
    reconcileMonitors(f.store, [{ ...f.monitor, target: 'https://b.example' }]);
    f.observe('b1', 'failing', now + 1);
    const second = f.observe('b2', 'failing', now + 2)!;
    const agent = new Agent(f.store, () => now + 2);
    const proposal = agent.propose(second.id, operator.id);
    assert.deepEqual([...proposal.evidenceIds].sort(), ['b1', 'b2']);
    assert.deepEqual(agent.read({ incidentId: f.incident.id }).evidence.map(o => o.id).sort(), ['a1', 'a2']);
    assert.equal(f.store.incident(f.incident.id)?.state, 'superseded');
});
test('a recovered episode and a later incident never share evidence', t => {
    const f = setup(t);
    f.observe('h1', 'healthy', now + 1);
    f.observe('h2', 'healthy', now + 2);
    f.observe('new1', 'failing', now + 3);
    const next = f.observe('new2', 'failing', now + 4)!;
    const proposal = new Agent(f.store, () => now + 4).propose(next.id, operator.id);
    assert.deepEqual([...proposal.evidenceIds].sort(), ['new1', 'new2']);
    assert.ok(!f.agent.read({ incidentId: f.incident.id }).evidence.some(o => o.id.startsWith('new')));
});
test('a freshly assembled proposal cannot approve day-old evidence', t => {
    const f = setup(t);
    const proposal = new Agent(f.store, () => now + 86400000).propose(f.incident.id, operator.id);
    assert.throws(() => new Policy(f.store, () => now + 86400000).approve(proposal.id, operator), (error: unknown) => error instanceof Fault && error.status === 409 && /evidence/i.test(error.message));
});
test('latest unknown observation cannot authorize acknowledgement', t => {
    const f = setup(t);
    f.observe('unknown', 'unknown', now + 1);
    const proposal = new Agent(f.store, () => now + 1).propose(f.incident.id, operator.id);
    assert.throws(() => new Policy(f.store, () => now + 1).approve(proposal.id, operator), /evidence/i);
});
for (const field of ['rationale', 'uncertainty', 'evidenceIds'] as const) {
    test(`approval rejects a changed reviewed ${field}`, t => {
        const f = setup(t);
        const proposal = f.agent.propose(f.incident.id, operator.id);
        const policy = new Policy(f.store, () => now);
        const { token } = policy.approve(proposal.id, operator);
        const edited = f.store.proposal(proposal.id)!;
        if (field === 'evidenceIds')
            edited.evidenceIds = ['a1'];
        else
            edited[field] += ' Altered after review.';
        f.store.putProposal(edited);
        assert.throws(() => policy.execute(proposal.id, proposal.action, proposal.args, token, operator));
        assert.equal(f.store.incident(f.incident.id)?.state, 'open');
    });
}
for (const end of ['recovery', 'removal', 'supersession'] as const) {
    for (const approved of [false, true]) {
        test(`${end} invalidates ${approved ? 'approved' : 'pending'} proposals visibly`, t => {
            const f = setup(t);
            const proposal = f.agent.propose(f.incident.id, operator.id);
            const policy = new Policy(f.store, () => now);
            const approval = approved ? policy.approve(proposal.id, operator) : undefined;
            if (end === 'recovery') {
                f.observe('h1', 'healthy', now + 1);
                f.observe('h2', 'healthy', now + 2);
            }
            else
                reconcileMonitors(f.store, end === 'removal' ? [] : [{ ...f.monitor, target: 'https://b.example' }]);
            assert.equal(f.store.proposal(proposal.id)?.state, 'invalidated');
            if (approval)
                assert.throws(() => policy.execute(proposal.id, proposal.action, proposal.args, approval.token, operator));
            assert.throws(() => f.agent.propose(f.incident.id, operator.id));
        });
    }
}
test('acknowledgement never automatically suggests suppressing monitoring', t => {
    const f = setup(t);
    const proposal = f.agent.propose(f.incident.id, operator.id);
    const policy = new Policy(f.store, () => now);
    const { token } = policy.approve(proposal.id, operator);
    policy.execute(proposal.id, proposal.action, proposal.args, token, operator);
    assert.throws(() => f.agent.propose(f.incident.id, operator.id), /acknowledged|response|pause/i);
    assert.equal(f.store.list<Proposal>('proposals').filter(p => p.action === 'monitor.pause').length, 0);
    assert.equal(f.store.list<Incident>('incidents').length, 1);
});
test('freshness boundary is inclusive, and approval expires as evidence ages', t => {
    const f = setup(t);
    const proposal = f.agent.propose(f.incident.id, operator.id);
    let clock = now + 600000;
    const policy = new Policy(f.store, () => clock);
    const { token } = policy.approve(proposal.id, operator);
    clock += 1;
    assert.throws(() => policy.execute(proposal.id, proposal.action, proposal.args, token, operator), /evidence.*stale/i);
    assert.equal(f.store.incident(f.incident.id)?.state, 'open');
});
test('changed recorded observation cannot execute an already approved snapshot', t => {
    const f = setup(t);
    const proposal = f.agent.propose(f.incident.id, operator.id);
    const policy = new Policy(f.store, () => now);
    const { token } = policy.approve(proposal.id, operator);
    const observation = f.store.observation('a2')!;
    observation.message = 'Changed after approval';
    f.store.db.prepare('UPDATE observations SET data=? WHERE id=?').run(JSON.stringify(observation), observation.id);
    assert.throws(() => policy.execute(proposal.id, proposal.action, proposal.args, token, operator), /evidence was changed/);
});
test('snapshot rejects cross-episode evidence even if its digest is recomputed', async (t) => {
    const f = setup(t);
    const proposal = f.agent.propose(f.incident.id, operator.id);
    const { contextDigest } = await import('../src/context.js');
    proposal.snapshot!.observations[0]!.episodeId = 'another-episode';
    proposal.contextDigest = contextDigest(proposal);
    f.store.putProposal(proposal);
    assert.throws(() => new Policy(f.store, () => now).approve(proposal.id, operator), /different episode/);
});
test('a delayed result for target A cannot change current target B or attach to B', t => {
    const f = setup(t);
    const previous = f.store.monitor(f.monitor.id)!;
    reconcileMonitors(f.store, [{ ...f.monitor, target: 'https://b.example' }]);
    recordObservation(f.store, {
        id: 'delayed-a', monitorId: previous.id, revision: previous.revision, target: previous.target,
        at: now + 1, outcome: 'failing', message: 'Old in-flight result', latencyMs: null,
        statusCode: 503, daysRemaining: null, source: 'test', mode: 'configured',
    });
    assert.equal(f.store.monitor(f.monitor.id)?.lastChecked, null);
    assert.equal(f.store.observation('delayed-a')?.episodeId, null);
    assert.equal(f.store.observation('delayed-a')?.target, 'https://a.example');
});
test('reviewed digest mismatch is rejected before granting an approval', t => {
    const f = setup(t);
    const proposal = f.agent.propose(f.incident.id, operator.id);
    assert.throws(() => new Policy(f.store, () => now).approve(proposal.id, operator, 300000, 'wrong-digest'), /Reviewed context changed/);
    assert.equal(f.store.proposal(proposal.id)?.state, 'pending');
});
test('freshness is bounded for long intervals and stricter for manual pause', async () => {
    const { freshnessLimit, evidenceReadiness } = await import('../src/freshness.js');
    assert.equal(freshnessLimit(86400000, 'incident.acknowledge'), 1800000);
    assert.equal(freshnessLimit(60000, 'monitor.pause'), 120000);
    assert.equal(evidenceReadiness([], null, 'incident.acknowledge', now).ready, false);
});

test('internal manual pause remains bounded and requires stricter current evidence', async t => {
    const f = setup(t);
    const proposal = f.agent.propose(f.incident.id, operator.id);
    const { contextDigest } = await import('../src/context.js');
    proposal.action = 'monitor.pause';
    proposal.args = { monitorId: f.monitor.id, minutes: 5 };
    proposal.rationale = 'Explicit manual schedule-only pause during investigation; this is not an automatic suggestion.';
    proposal.contextDigest = contextDigest(proposal);
    f.store.putProposal(proposal);
    assert.throws(() => new Policy(f.store, () => now + 120_001).approve(proposal.id, operator), /evidence.*stale/i);
    const policy = new Policy(f.store, () => now + 120_000);
    const { token } = policy.approve(proposal.id, operator);
    policy.execute(proposal.id, proposal.action, proposal.args, token, operator);
    assert.equal(f.store.monitor(f.monitor.id)?.pausedUntil, now + 420_000);
});

test('new target gets its own immediate schedule and an old worker cannot release its lease', t => {
    const f = setup(t);
    const oldRun = f.store.claimDue(now)[0]!;
    reconcileMonitors(f.store, [{ ...f.monitor, target: 'https://b.example', intervalMs: 10_000 }]);
    const newRun = f.store.claimDue(now + 1)[0];
    assert.ok(newRun, 'Target B must be scheduled independently of target A’s in-flight lease');
    f.store.finishRun(oldRun.monitor, oldRun.runId, now + 2, 'failing');
    const schedule = f.store.db.prepare('SELECT next_due,lease_until FROM monitors WHERE id=?').get(f.monitor.id) as {next_due:number;lease_until:number};
    assert.equal(schedule.lease_until, now + 30_001);
    assert.equal(f.store.claimDue(now + 3).length, 0);
});
