import { fileURLToPath } from 'node:url';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { Store } from './store.js';
import { seedSamples } from './seed.js';
import { application } from './server.js';
import { loadMonitors, reconcileMonitors } from './config.js';
import { loadRuntime } from './runtime.js';
import { TelegramNotifier } from './notify.js';
if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Sentinel requires Node 22 or newer.');
// Node gives each resolved address 250 ms to accept before it tries the next one. A distant host can need longer, and on
// a server with no IPv6 route the next address fails at once, so a healthy site looks down and Telegram looks unreachable.
// Checks and sends keep their own overall timeouts.
setDefaultAutoSelectFamilyAttemptTimeout(2500);
const root = fileURLToPath(new URL('../../', import.meta.url));
const runtime = loadRuntime();
const store = new Store(runtime.dbPath);
// Cloud databases never contain fictional fixtures; the local demo keeps its offline samples.
if (runtime.mode === 'local') seedSamples(store);
const { server, heartbeatServer, scheduler, dispatcher, auth } = application(store, root, {
  deployment: runtime.mode, publicOrigin: runtime.publicOrigin, egress: runtime.egress,
  notifier: runtime.telegram ? new TelegramNotifier(runtime.telegram.token, runtime.telegram.chatId) : null,
  retentionMs: runtime.retentionDays * 86_400_000, heartbeatListener: !!runtime.heartbeat, heartbeatHosts: runtime.heartbeat?.hosts ?? [],
});
if (runtime.mode === 'cloud' && !auth.hasOperator()) {
  store.close();
  throw new Error('Cloud mode needs at least one operator account. Create one with: npm run auth -- create <username> operator');
}
reconcileMonitors(store, loadMonitors(runtime.configPath, runtime.egress));
server.listen(runtime.port, runtime.host, () => console.log(`Sentinel (${runtime.mode}): http://${runtime.host}:${runtime.port} · ${runtime.mode === 'local' ? 'synthetic samples + configured checks' : 'live monitoring, sign-in required'} · Telegram ${dispatcher.configured ? 'configured' : 'not configured'} · Node ${process.versions.node}, SQLite ${process.versions.sqlite}`));
heartbeatServer?.listen(runtime.heartbeat!.port, runtime.heartbeat!.host, () => console.log(`Sentinel heartbeat ingress: http://${runtime.heartbeat!.host}:${runtime.heartbeat!.port} (POST /hb/<id> only)`));
const timer = setInterval(() => {
  scheduler.tick().catch(() => console.error('Scheduler tick failed; see local audit.'));
  dispatcher.tick().catch(() => console.error('Notification dispatch failed; see the delivery list.'));
}, 1000);
let closing = false;
async function shutdown() {
  if (closing) return; closing = true; clearInterval(timer);
  // Systemd waits TimeoutStopSec, then kills. Close idle sockets now and force the rest after a short grace.
  const force = setTimeout(() => { server.closeAllConnections(); heartbeatServer?.closeAllConnections(); }, 5000);
  force.unref();
  const closed = (s: typeof server | null) => s ? new Promise<void>(resolve => { s.close(() => resolve()); s.closeIdleConnections(); }) : Promise.resolve();
  await Promise.all([closed(server), closed(heartbeatServer)]);
  clearTimeout(force);
  // Wait for active observations before closing the store.
  await scheduler.drain(); store.close();
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
