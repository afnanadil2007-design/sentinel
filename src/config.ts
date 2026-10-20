import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newMonitor } from './lifecycle.js';
import { object, string } from './schema.js';
import { targetUrl, isPrivateAddress } from './network.js';
import { Store } from './store.js';
import type { Monitor } from './types.js';
export function loadMonitors(path?: string): Monitor[] {
  if (!path) return [];
  const config = object(JSON.parse(readFileSync(resolve(path), 'utf8')));
  if (!Array.isArray(config.monitors) || config.monitors.length > 20) throw new Error('Configure at most 20 monitors.');
  return config.monitors.map((raw, index) => {
    const data = object(raw);
    if (data.kind !== 'http' && data.kind !== 'tls') throw new Error('Configured monitors support http or tls.');
    const target = string(data.target, 'Target', 1000);
    const url = targetUrl(target, data.kind);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isPrivateAddress(host) && /^[\da-fA-F:.]+$/.test(host) || /^(localhost|.*\.(local|internal|localhost))$/i.test(host)) throw new Error('Private monitor targets are refused.');
    const intervalMs = data.intervalMs ?? 60_000;
    if (typeof intervalMs !== 'number' || !Number.isInteger(intervalMs) || intervalMs < 10_000 || intervalMs > 86_400_000) throw new Error('Monitor intervals must be 10000–86400000 ms.');
    return newMonitor({ id: `configured-${string(data.id ?? String(index), 'Monitor ID', 60)}`, name: string(data.name, 'Name', 100), kind: data.kind, target, intervalMs });
  });
}

export function reconcileMonitors(store: Store, configured: Monitor[]): void {
  if (new Set(configured.map(m => m.id)).size !== configured.length) throw new Error('Monitor IDs must be unique.');
  store.transaction(() => {
    const ids = new Set(configured.map(m => m.id));
    for (const existing of store.list<Monitor>('monitors')) {
      if (existing.mode === 'configured' && !ids.has(existing.id)) store.putMonitor({ ...existing, enabled: false });
    }
    for (const definition of configured) {
      const existing = store.monitor(definition.id);
      if (existing && existing.target === definition.target && existing.kind === definition.kind) {
        store.putMonitor({ ...definition, status: existing.status, failureStreak: existing.failureStreak, successStreak: existing.successStreak, lastChecked: existing.lastChecked, pausedUntil: existing.pausedUntil });
      } else {
        if (existing) for (const incident of store.list<import('./types.js').Incident>('incidents').filter(i => i.monitorId === existing.id && i.state !== 'resolved')) {
          incident.state = 'resolved'; incident.note = 'Monitor target changed; previous evidence is no longer current.'; incident.updatedAt = Date.now(); store.putIncident(incident);
          store.audit('configuration', 'incident.superseded', incident.id, incident.note);
        }
        store.putMonitor(definition);
      }
    }
  });
}
