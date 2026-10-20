import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { seedSamples } from '../src/seed.js';
import type { Incident, Principal, Proposal } from '../src/types.js';
export const operator: Principal = { id: 'test-operator', role: 'operator' };
export const viewer: Principal = { id: 'test-viewer', role: 'viewer' };
export function fixture(now = Date.now()) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-test-'));
  const path = join(dir, 'test.db'); const store = new Store(path); seedSamples(store, now);
  const incident = store.list<Incident>('incidents').find(i => i.monitorId === 'sample-api')!;
  const proposal = store.list<Proposal>('proposals').find(p => p.incidentId === incident.id)!;
  return { store, dir, path, incident, proposal, cleanup() { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}
