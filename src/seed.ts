import { Store } from './store.js';
import { newMonitor, recordObservation } from './lifecycle.js';
import { Agent } from './agent.js';
import type { Observation } from './types.js';
export function seedSamples(store: Store, now = Date.now()): void {
  if (store.control('sample-seeded') === 'true') return;
  const inputs = [
    { id: 'sample-api', name: 'Public API', kind: 'http' as const, target: 'https://api.northstar.example/health', statusCode: 503, daysRemaining: null, latencyMs: 1120, message: 'HTTP 503 Service Unavailable. Origin returned an error; root cause unknown.', failing: true },
    { id: 'sample-tls', name: 'Edge certificate', kind: 'tls' as const, target: 'https://edge.northstar.example', statusCode: null, daysRemaining: 6, latencyMs: 84, message: 'Certificate expires in 6 days. Warning threshold: 14 days.', failing: true },
    { id: 'sample-backup', name: 'Nightly backup', kind: 'heartbeat' as const, target: 'backup-worker / daily', statusCode: null, daysRemaining: null, latencyMs: null, message: 'Expected heartbeat was not received within the configured grace period.', failing: true },
    { id: 'sample-docs', name: 'Documentation', kind: 'http' as const, target: 'https://docs.northstar.example', statusCode: 200, daysRemaining: null, latencyMs: 146, message: 'HTTP 200 OK. Endpoint responded within the timeout.', failing: false },
  ];
  for (const input of inputs) {
    store.putMonitor(newMonitor({ id: input.id, name: input.name, kind: input.kind, target: input.target, mode: 'sample' }));
    for (let n = 0; n < 4; n++) {
      const healthy = n === 0 || !input.failing;
      const observation: Observation = { id: `${input.id}-obs-${n}`, monitorId: input.id, at: now - (8 - n * 2) * 60_000, outcome: healthy ? 'healthy' : 'failing', message: healthy ? input.kind === 'http' ? 'HTTP 200 OK. Last healthy observation.' : 'Last healthy sample observation.' : input.message, statusCode: healthy && input.kind === 'http' ? 200 : input.statusCode, latencyMs: healthy ? 146 : input.latencyMs, daysRemaining: healthy && input.kind === 'tls' ? 20 : input.daysRemaining, source: 'Synthetic fixture · not a production request', mode: 'sample' };
      recordObservation(store, observation);
    }
  }
  const apiIncident = store.list<import('./types.js').Incident>('incidents').find(i => i.monitorId === 'sample-api');
  if (apiIncident) {
    apiIncident.title = 'Public API is returning service errors'; store.putIncident(apiIncident);
    new Agent(store, () => now).propose(apiIncident.id, 'sample-generator');
  }
  store.setControl('sample-seeded', 'true');
  store.audit('sample-generator', 'sample.loaded', 'system', 'Four synthetic monitors loaded. These fixtures do not make network requests.', now);
}
