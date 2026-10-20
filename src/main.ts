import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { seedSamples } from './seed.js';
import { application } from './server.js';
import { loadMonitors, reconcileMonitors } from './config.js';
if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Sentinel requires Node 22 or newer.');
const root = fileURLToPath(new URL('../../', import.meta.url));
const port = Number(process.env.SENTINEL_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a port from 1024 to 65535.');
const store = new Store(resolve(process.env.SENTINEL_DB ?? 'data/sentinel.db'));
seedSamples(store);
reconcileMonitors(store, loadMonitors(process.env.SENTINEL_CONFIG));
const { server, scheduler } = application(store, root);
server.listen(port, '127.0.0.1', () => console.log(`Sentinel: http://127.0.0.1:${port} · synthetic samples + explicitly configured checks · Node ${process.versions.node}, SQLite ${process.versions.sqlite}`));
const timer = setInterval(() => { scheduler.tick().catch(() => console.error('Scheduler tick failed; see local audit.')); }, 1000);
let closing = false;
async function shutdown() {
  if (closing) return; closing = true; clearInterval(timer);
  server.close(async () => {
    // Wait for active observations before closing the store.
    await scheduler.drain(); store.close();
  });
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
