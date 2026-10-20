import { Store } from '../src/store.js';
import { Policy } from '../src/policy.js';
import type { Principal, Proposal } from '../src/types.js';
process.on('message', (data: { path: string; proposal: Proposal; token: string; principal: Principal }) => {
  const store = new Store(data.path);
  try {
    new Policy(store).execute(data.proposal.id, data.proposal.action, data.proposal.args, data.token, data.principal);
    process.send?.({ ok: true });
  } catch { process.send?.({ ok: false }); }
  finally { store.close(); process.disconnect(); }
});
process.send?.('ready');
