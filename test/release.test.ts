import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent.js';
import { reconcileMonitors } from '../src/config.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { Policy } from '../src/policy.js';
import { Store } from '../src/store.js';
import { Fault, type Incident, type Observation, type Proposal } from '../src/types.js';
import { operator } from './helpers.js';

const now = 2_000_000_000_000;
function setup(t: { after(fn: () => void): void }) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const monitor = newMonitor({ id: 'configured-api', name: 'API', kind: 'http', target: 'https://a.example' });
  reconcileMonitors(store, [monitor]);
  const observe = (key: string, outcome: Observation['outcome'], at = now) => recordObservation(store, {
    id: key, monitorId: monitor.id, at, outcome, message: `Fixture ${key}`,
    latencyMs: 10, statusCode: outcome === 'healthy' ? 200 : 503,
    daysRemaining: null, source: 'release regression fixture', mode: 'configured',
  });
  observe('a1', 'failing', now - 60_000);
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
  const proposal = new Agent(f.store, () => now + 86_400_000).propose(f.incident.id, operator.id);
  assert.throws(() => new Policy(f.store, () => now + 86_400_000).approve(proposal.id, operator),
    (error: unknown) => error instanceof Fault && error.status === 409 && /evidence/i.test(error.message));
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
    if (field === 'evidenceIds') edited.evidenceIds = ['a1'];
    else edited[field] += ' Altered after review.';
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
      } else reconcileMonitors(f.store, end === 'removal' ? [] : [{ ...f.monitor, target: 'https://b.example' }]);
      assert.equal(f.store.proposal(proposal.id)?.state, 'invalidated');
      if (approval) assert.throws(() => policy.execute(proposal.id, proposal.action, proposal.args, approval.token, operator));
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
