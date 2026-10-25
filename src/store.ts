import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrate } from './migrations.js';
import { activeIncident, id, type Monitor, type Observation, type Incident, type Proposal, type AuditEntry } from './types.js';
type DataRow = {
    data: string;
};
export class Store {
    readonly db: DatabaseSync;
    constructor(public path: string) {
        if (path !== ':memory:')
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        this.db = new DatabaseSync(path);
        this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
        if (path !== ':memory:')
            chmodSync(path, 0o600);
        migrate(this.db);
    }
    schemaVersion(): number {
        return (this.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }).version;
    }
    transaction<T>(fn: () => T): T {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = fn();
            this.db.exec('COMMIT');
            return result;
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    list<T>(table: 'monitors' | 'observations' | 'incidents' | 'proposals'): T[] {
        return (this.db.prepare(`SELECT data FROM ${table}`).all() as DataRow[]).map(row => JSON.parse(row.data) as T);
    }
    monitor(key: string): Monitor | undefined { return this.list<Monitor>('monitors').find(row => row.id === key); }
    incident(key: string): Incident | undefined { return this.list<Incident>('incidents').find(row => row.id === key); }
    proposal(key: string): Proposal | undefined { return this.list<Proposal>('proposals').find(row => row.id === key); }
    putMonitor(m: Monitor, nextDue?: number): void {
        this.db.prepare(`INSERT INTO monitors(id,data,next_due) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
            next_due=CASE WHEN json_extract(monitors.data,'$.revision') IS NOT json_extract(excluded.data,'$.revision') THEN excluded.next_due ELSE monitors.next_due END,
            lease_until=CASE WHEN json_extract(monitors.data,'$.revision') IS NOT json_extract(excluded.data,'$.revision') THEN 0 ELSE monitors.lease_until END,
            data=excluded.data`).run(m.id, JSON.stringify(m), nextDue ?? Date.now());
        this.db.prepare('INSERT OR IGNORE INTO monitor_revisions VALUES(?,?,?)').run(m.revision, m.id, JSON.stringify(m));
    }
    putIncident(incident: Incident): void {
        this.db.prepare(`INSERT INTO incidents VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data`).run(incident.id, incident.monitorId, activeIncident(incident) ? incident.state : 'resolved', JSON.stringify(incident));
    }
    putProposal(proposal: Proposal): void {
        this.db.prepare(`INSERT INTO proposals VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data`).run(proposal.id, proposal.incidentId, proposal.state, JSON.stringify(proposal));
    }
    observe(o: Observation): void { this.db.prepare('INSERT INTO observations VALUES(?,?,?,?)').run(o.id, o.monitorId, o.at, JSON.stringify(o)); }
    observations(monitorId: string): Observation[] {
        return (this.db.prepare('SELECT data FROM observations WHERE monitor_id=? ORDER BY at DESC, rowid DESC LIMIT 40').all(monitorId) as DataRow[]).map(row => JSON.parse(row.data) as Observation);
    }
    incidentObservations(incident: Incident): Observation[] {
        if (!incident.revision || incident.provenance !== 'verified')
            return [];
        const rows = this.db.prepare(`SELECT data FROM observations
      WHERE monitor_id=? AND json_extract(data,'$.revision')=?
      AND json_extract(data,'$.episodeId')=? ORDER BY at DESC, rowid DESC`).all(incident.monitorId, incident.revision, incident.id) as DataRow[];
        return rows.map(row => JSON.parse(row.data) as Observation);
    }
    observation(key: string): Observation | undefined {
        const row = this.db.prepare('SELECT data FROM observations WHERE id=?').get(key) as DataRow | undefined;
        return row ? JSON.parse(row.data) as Observation : undefined;
    }
    assignEpisode(key: string, incident: Incident): void {
        const observation = this.observation(key);
        if (!observation || observation.revision !== incident.revision || observation.episodeId) {
            throw new Error('Cannot assign evidence across revisions or episodes');
        }
        observation.episodeId = incident.id;
        this.db.prepare('UPDATE observations SET data=? WHERE id=?').run(JSON.stringify(observation), key);
    }
    invalidateProposals(incidentId: string, reason: string, at = Date.now()): void {
        for (const proposal of this.list<Proposal>('proposals')) {
            if (proposal.incidentId !== incidentId || !['pending', 'approved'].includes(proposal.state))
                continue;
            proposal.state = 'invalidated';
            proposal.invalidationReason = reason;
            this.putProposal(proposal);
            this.audit('lifecycle', 'response.invalidated', incidentId, reason, at);
        }
    }
    audit(actor: string, kind: string, target: string, detail: string, at = Date.now()): void {
        this.db.prepare('INSERT INTO audit(at,actor,kind,target,detail) VALUES(?,?,?,?,?)').run(at, actor, kind, target, detail);
    }
    audits(target?: string): AuditEntry[] {
        return (target ? this.db.prepare('SELECT * FROM audit WHERE target=? ORDER BY sequence DESC LIMIT 100').all(target) : this.db.prepare('SELECT * FROM audit ORDER BY sequence DESC LIMIT 100').all()) as unknown as AuditEntry[];
    }
    control(key: string): string | undefined {
        return (this.db.prepare('SELECT value FROM controls WHERE key=?').get(key) as {
            value: string;
        } | undefined)?.value;
    }
    setControl(key: string, value: string): void { this.db.prepare('INSERT INTO controls VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); }
    claimDue(now: number): {
        monitor: Monitor;
        runId: string;
    }[] {
        return this.transaction(() => {
            const candidates = (this.db.prepare("SELECT data FROM monitors WHERE next_due<=? AND lease_until<=? AND json_extract(data,'$.mode')='configured' AND json_extract(data,'$.enabled')=1 AND json_extract(data,'$.pausedUntil')<=? ORDER BY next_due LIMIT 4").all(now, now, now) as DataRow[]).map(r => JSON.parse(r.data) as Monitor);
            return candidates.filter(m => m.mode === 'configured' && m.pausedUntil <= now).map(m => {
                const runId = id('run');
                this.db.prepare('UPDATE monitors SET lease_until=? WHERE id=?').run(now + 30000, m.id);
                this.db.prepare('INSERT INTO check_runs(id,monitor_id,started) VALUES(?,?,?)').run(runId, m.id, now);
                return { monitor: m, runId };
            });
        });
    }
    finishRun(monitor: Monitor, runId: string, now: number, outcome: string): void {
        this.db.prepare("UPDATE monitors SET lease_until=0,next_due=? WHERE id=? AND json_extract(data,'$.revision')=?").run(now + monitor.intervalMs, monitor.id, monitor.revision);
        this.db.prepare('UPDATE check_runs SET completed=?,outcome=? WHERE id=?').run(now, outcome, runId);
    }
    close(): void { this.db.close(); }
}
