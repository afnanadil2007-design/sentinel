import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrate } from './migrations.js';
import { activeIncident, id, type Mode, type Monitor, type Observation, type Incident, type Proposal, type AuditEntry } from './types.js';
type DataRow = {
    data: string;
};
const parse = <T>(row: unknown): T => JSON.parse((row as DataRow).data) as T;
export class Store {
    readonly db: DatabaseSync;
    private depth = 0;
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
    /**
     * Writers serialize through BEGIN IMMEDIATE. A nested call joins the outer transaction, so heartbeat
     * ingestion, observation recording and outbox enqueue commit or roll back as one unit.
     */
    transaction<T>(fn: () => T): T {
        if (this.depth > 0)
            return fn();
        this.db.exec('BEGIN IMMEDIATE');
        this.depth = 1;
        try {
            const result = fn();
            this.db.exec('COMMIT');
            return result;
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
        finally {
            this.depth = 0;
        }
    }
    list<T>(table: 'monitors' | 'observations' | 'incidents' | 'proposals'): T[] {
        return (this.db.prepare(`SELECT data FROM ${table}`).all() as DataRow[]).map(row => JSON.parse(row.data) as T);
    }
    monitor(key: string): Monitor | undefined {
        const row = this.db.prepare('SELECT data FROM monitors WHERE id=?').get(key);
        return row ? parse<Monitor>(row) : undefined;
    }
    incident(key: string): Incident | undefined {
        const row = this.db.prepare('SELECT data FROM incidents WHERE id=?').get(key);
        return row ? parse<Incident>(row) : undefined;
    }
    proposal(key: string): Proposal | undefined {
        const row = this.db.prepare('SELECT data FROM proposals WHERE id=?').get(key);
        return row ? parse<Proposal>(row) : undefined;
    }
    monitorsByMode(mode: Mode): Monitor[] {
        return (this.db.prepare("SELECT data FROM monitors WHERE json_extract(data,'$.mode')=? ORDER BY rowid").all(mode) as DataRow[]).map(row => JSON.parse(row.data) as Monitor);
    }
    /** All active incidents plus the newest resolved ones: a bounded workspace payload. */
    /** Every active incident plus the most recent `historyLimit` ended ones, in the order they were opened. */
    workspaceIncidents(mode: Mode, historyLimit = 200): Incident[] {
        type Row = DataRow & { rowid: number };
        const active = this.db.prepare("SELECT rowid, data FROM incidents WHERE state<>'resolved' AND json_extract(data,'$.mode')=?").all(mode) as Row[];
        const ended = this.db.prepare("SELECT rowid, data FROM incidents WHERE state='resolved' AND json_extract(data,'$.mode')=? ORDER BY rowid DESC LIMIT ?").all(mode, historyLimit) as Row[];
        return [...active, ...ended].sort((a, b) => a.rowid - b.rowid).map(row => JSON.parse(row.data) as Incident);
    }
    proposalsForIncident(incidentId: string): Proposal[] {
        return (this.db.prepare('SELECT data FROM proposals WHERE incident_id=? ORDER BY rowid').all(incidentId) as DataRow[]).map(row => JSON.parse(row.data) as Proposal);
    }
    proposalsForIncidents(ids: string[]): Proposal[] {
        const out: Proposal[] = [];
        for (let i = 0; i < ids.length; i += 100) {
            const chunk = ids.slice(i, i + 100);
            if (!chunk.length)
                continue;
            const rows = this.db.prepare(`SELECT data FROM proposals WHERE incident_id IN (${chunk.map(() => '?').join(',')}) ORDER BY rowid`).all(...chunk) as DataRow[];
            out.push(...rows.map(row => JSON.parse(row.data) as Proposal));
        }
        return out;
    }
    activeIncidentFor(monitorId: string): Incident | undefined {
        const row = this.db.prepare("SELECT data FROM incidents WHERE monitor_id=? AND state<>'resolved'").get(monitorId);
        return row ? parse<Incident>(row) : undefined;
    }
    putMonitor(m: Monitor, nextDue?: number): void {
        this.db.prepare(`INSERT INTO monitors(id,data,next_due) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
            next_due=CASE WHEN json_extract(monitors.data,'$.revision') IS NOT json_extract(excluded.data,'$.revision') THEN excluded.next_due ELSE monitors.next_due END,
            lease_until=CASE WHEN json_extract(monitors.data,'$.revision') IS NOT json_extract(excluded.data,'$.revision') THEN 0 ELSE monitors.lease_until END,
            data=excluded.data`).run(m.id, JSON.stringify(m), nextDue ?? Date.now());
        this.db.prepare('INSERT OR IGNORE INTO monitor_revisions VALUES(?,?,?)').run(m.revision, m.id, JSON.stringify(m));
    }
    /** Move the next evaluation time of a monitor without touching its definition. */
    reschedule(monitorId: string, nextDue: number): void {
        this.db.prepare('UPDATE monitors SET next_due=? WHERE id=?').run(nextDue, monitorId);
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
    /** Newest healthy observation of the monitor's current revision, used for "last success" wording. */
    lastHealthy(monitorId: string, revision: string): Observation | undefined {
        const row = this.db.prepare(`SELECT data FROM observations WHERE monitor_id=? AND json_extract(data,'$.revision')=?
            AND json_extract(data,'$.outcome')='healthy' ORDER BY at DESC, rowid DESC LIMIT 1`).get(monitorId, revision);
        return row ? parse<Observation>(row) : undefined;
    }
    /** Outcome counts per monitor and time bucket. Bounded by monitors x buckets, served by observation_time. */
    /** Hourly outcome counts for each monitor's current revision only. A changed target starts a clean record. */
    outcomeBuckets(monitors: { id: string; revision: string | null | undefined }[], since: number, bucketMs: number): { monitorId: string; bucket: number; outcome: string; n: number }[] {
        const out: { monitorId: string; bucket: number; outcome: string; n: number }[] = [];
        const statement = this.db.prepare(`SELECT monitor_id AS monitorId, CAST((at - ?) / ? AS INTEGER) AS bucket, json_extract(data,'$.outcome') AS outcome,
            COUNT(*) AS n FROM observations
            WHERE monitor_id=? AND at>=? AND json_extract(data,'$.provenance') IS 'verified' AND json_extract(data,'$.revision') IS ? GROUP BY bucket, outcome`);
        for (const monitor of monitors)
            out.push(...statement.all(since, bucketMs, monitor.id, since, monitor.revision ?? null) as typeof out);
        return out;
    }
    lastLatency(monitorId: string): number | null {
        const row = this.db.prepare(`SELECT json_extract(data,'$.latencyMs') AS latency FROM observations WHERE monitor_id=?
            AND json_extract(data,'$.latencyMs') IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1`).get(monitorId) as { latency: number | null } | undefined;
        return row?.latency ?? null;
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
        for (const proposal of this.proposalsForIncident(incidentId)) {
            if (!['pending', 'approved'].includes(proposal.state))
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
    audits(target?: string, before?: number, limit = 100): AuditEntry[] {
        const bound = Math.min(Math.max(1, Math.floor(limit)), 200);
        const cursor = before ?? Number.MAX_SAFE_INTEGER;
        return (target
            ? this.db.prepare('SELECT * FROM audit WHERE target=? AND sequence<? ORDER BY sequence DESC LIMIT ?').all(target, cursor, bound)
            : this.db.prepare('SELECT * FROM audit WHERE sequence<? ORDER BY sequence DESC LIMIT ?').all(cursor, bound)) as unknown as AuditEntry[];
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
            const candidates = (this.db.prepare(`SELECT data FROM monitors WHERE next_due<=? AND lease_until<=?
                AND json_extract(data,'$.mode')='configured' AND json_extract(data,'$.enabled')=1
                AND json_extract(data,'$.archived') IS NOT 1 AND json_extract(data,'$.paused') IS NOT 1
                AND json_extract(data,'$.pausedUntil')<=? ORDER BY next_due LIMIT 4`).all(now, now, now) as DataRow[]).map(r => JSON.parse(r.data) as Monitor);
            return candidates.filter(m => m.mode === 'configured' && m.pausedUntil <= now).map(m => {
                const runId = id('run');
                this.db.prepare('UPDATE monitors SET lease_until=? WHERE id=?').run(now + 30000, m.id);
                this.db.prepare('INSERT INTO check_runs(id,monitor_id,started) VALUES(?,?,?)').run(runId, m.id, now);
                return { monitor: m, runId };
            });
        });
    }
    /** Release the lease and schedule the next evaluation, but only for the revision that was claimed. */
    finishRun(monitor: Monitor, runId: string, now: number, outcome: string, nextDue?: number): void {
        this.db.prepare("UPDATE monitors SET lease_until=0,next_due=? WHERE id=? AND json_extract(data,'$.revision')=?").run(nextDue ?? now + monitor.intervalMs, monitor.id, monitor.revision);
        this.db.prepare('UPDATE check_runs SET completed=?,outcome=? WHERE id=?').run(now, outcome, runId);
    }
    /**
     * Bounded retention. Deletes only operational noise older than the cutoff: observations that never joined an
     * incident episode, heartbeat signal rows (keeping the newest per monitor) and finished check runs, plus
     * terminal outbox rows. Audit, episode evidence, proposals and approvals are never deleted.
     */
    prune(now: number, retentionMs: number): { observations: number; signals: number; runs: number; outbox: number; sessions: number } {
        const cutoff = now - retentionMs;
        return this.transaction(() => {
            const count = (sql: string, ...args: (number | string)[]) => Number(this.db.prepare(sql).run(...args).changes);
            return {
                observations: count("DELETE FROM observations WHERE at<? AND json_extract(data,'$.episodeId') IS NULL", cutoff),
                signals: count(`DELETE FROM heartbeat_signals WHERE received_at<? AND id NOT IN
                    (SELECT id FROM heartbeat_signals s WHERE received_at=(SELECT MAX(received_at) FROM heartbeat_signals WHERE monitor_id=s.monitor_id))`, cutoff),
                runs: count('DELETE FROM check_runs WHERE started<?', cutoff),
                outbox: count("DELETE FROM outbox WHERE state IN ('sent','failed','expired') AND updated_at<?", cutoff),
                sessions: count('DELETE FROM sessions WHERE expires_at<?', now),
            };
        });
    }
    close(): void { this.db.close(); }
}
