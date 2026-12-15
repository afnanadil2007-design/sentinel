import { randomUUID } from 'node:crypto';
import type { Monitor, Incident, Observation, Proposal } from './types.js';
import type { DatabaseSync } from 'node:sqlite';
export const SCHEMA_VERSION = 3;
export function migrate(db: DatabaseSync): void {
    db.exec('BEGIN IMMEDIATE');
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, at INTEGER NOT NULL)`);
        const newest = (db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number | null }).version ?? 0;
        // An older build must never run against data a newer build reshaped; restore a backup taken before the upgrade instead.
        if (newest > SCHEMA_VERSION)
            throw new Error(`Database schema ${newest} is newer than this build supports (${SCHEMA_VERSION}). Refusing to open it; restore a backup taken before the upgrade.`);
        if (!db.prepare('SELECT version FROM schema_migrations WHERE version=1').get()) {
            db.exec(`
        CREATE TABLE monitors(id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)), next_due INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE observations(id TEXT PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES monitors(id), at INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)));
        CREATE INDEX observation_time ON observations(monitor_id, at DESC);
        CREATE TABLE incidents(id TEXT PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES monitors(id), state TEXT NOT NULL CHECK(state IN ('open','acknowledged','resolved')), data TEXT NOT NULL CHECK(json_valid(data)));
        CREATE UNIQUE INDEX one_active_incident ON incidents(monitor_id) WHERE state <> 'resolved';
        CREATE TABLE proposals(id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), state TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)));
        CREATE TABLE approvals(id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL UNIQUE REFERENCES proposals(id), binding TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL, used_at INTEGER, actor TEXT NOT NULL);
        CREATE TABLE controls(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE check_runs(id TEXT PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES monitors(id), started INTEGER NOT NULL, completed INTEGER, outcome TEXT);
        CREATE TABLE audit(sequence INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE TRIGGER immutable_audit_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
        CREATE TRIGGER immutable_audit_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
      `);
            db.prepare('INSERT INTO schema_migrations VALUES(1,?)').run(Date.now());
        }
        if (!db.prepare('SELECT version FROM schema_migrations WHERE version=2').get()) {
            db.exec(`CREATE TABLE monitor_revisions(
        id TEXT PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES monitors(id),
        data TEXT NOT NULL CHECK(json_valid(data))
      );
      CREATE INDEX observation_episode ON observations(json_extract(data,'$.episodeId'), at DESC);`);
            // V1 stored neither target revisions nor episode links. Never infer them from timestamps.
            const rows = (table: string) => db.prepare(`SELECT id,data FROM ${table}`).all() as {
                id: string;
                data: string;
            }[];
            for (const row of rows('monitors')) {
                const monitor = JSON.parse(row.data) as Monitor;
                monitor.revision = `rev_${randomUUID()}`;
                monitor.status = 'unknown';
                monitor.lastChecked = null;
                monitor.failureStreak = 0;
                monitor.successStreak = 0;
                monitor.pendingFailureId = null;
                db.prepare('UPDATE monitors SET data=? WHERE id=?').run(JSON.stringify(monitor), row.id);
                db.prepare('INSERT INTO monitor_revisions VALUES(?,?,?)').run(monitor.revision, monitor.id, JSON.stringify(monitor));
            }
            for (const row of rows('observations')) {
                const observation = JSON.parse(row.data) as Observation;
                Object.assign(observation, { revision: null, episodeId: null, target: null, provenance: 'legacy-ambiguous' });
                db.prepare('UPDATE observations SET data=? WHERE id=?').run(JSON.stringify(observation), row.id);
            }
            for (const row of rows('incidents')) {
                const incident = JSON.parse(row.data) as Incident;
                Object.assign(incident, { revision: null, monitorSnapshot: null, triggeringIds: [], provenance: 'legacy-ambiguous' });
                if (incident.state !== 'resolved') {
                    incident.state = 'superseded';
                    incident.note = 'Legacy evidence ownership is ambiguous. Retained for inspection; new checks start a verified episode.';
                }
                db.prepare('UPDATE incidents SET state=?,data=? WHERE id=?').run('resolved', JSON.stringify(incident), row.id);
            }
            for (const row of rows('proposals')) {
                const proposal = JSON.parse(row.data) as Proposal;
                proposal.snapshot = null;
                proposal.contextDigest = null;
                if (proposal.state === 'pending' || proposal.state === 'approved') {
                    proposal.state = 'invalidated';
                    proposal.invalidationReason = 'Legacy proposal has no verifiable episode or reviewed evidence snapshot.';
                }
                db.prepare('UPDATE proposals SET state=?,data=? WHERE id=?').run(proposal.state, JSON.stringify(proposal), row.id);
            }
            db.prepare('INSERT INTO schema_migrations VALUES(2,?)').run(Date.now());
        }
        if (!db.prepare('SELECT version FROM schema_migrations WHERE version=3').get()) {
            // v3 is additive: heartbeat credentials/signals, the notification outbox, cloud users/sessions and
            // lookup indexes. Existing evidence, audit, approvals and signing material are not rewritten.
            db.exec(`
        CREATE TABLE heartbeat_credentials(
          monitor_id TEXT PRIMARY KEY REFERENCES monitors(id),
          digest TEXT NOT NULL, created_at INTEGER NOT NULL, rotated_at INTEGER
        );
        CREATE TABLE heartbeat_signals(
          id TEXT PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES monitors(id),
          revision TEXT NOT NULL, run_id TEXT, received_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX heartbeat_run_unique ON heartbeat_signals(monitor_id, revision, run_id) WHERE run_id IS NOT NULL;
        CREATE INDEX heartbeat_latest ON heartbeat_signals(monitor_id, received_at DESC);
        CREATE TABLE outbox(
          id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, channel TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('incident.opened','incident.resolved','test')),
          monitor_id TEXT, incident_id TEXT, payload TEXT NOT NULL CHECK(json_valid(payload)),
          state TEXT NOT NULL CHECK(state IN ('pending','sending','sent','failed','expired')),
          attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0,
          last_error TEXT, provider_message_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER
        );
        CREATE INDEX outbox_due ON outbox(state, next_attempt_at);
        CREATE INDEX outbox_incident ON outbox(incident_id);
        CREATE TABLE users(
          username TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('operator','viewer')),
          password_hash TEXT NOT NULL, created_at INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE sessions(
          token_digest TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
          created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
        );
        CREATE INDEX session_user ON sessions(username);
        CREATE INDEX incident_monitor ON incidents(monitor_id);
        CREATE INDEX proposal_incident ON proposals(incident_id);`);
            // Every pre-v3 live monitor came from a configuration file; samples came from the fixture loader.
            for (const row of db.prepare('SELECT id,data FROM monitors').all() as { id: string; data: string }[]) {
                const monitor = JSON.parse(row.data) as Monitor;
                if (monitor.source) continue;
                monitor.source = monitor.mode === 'sample' ? 'sample' : 'config';
                db.prepare('UPDATE monitors SET data=? WHERE id=?').run(JSON.stringify(monitor), row.id);
            }
            db.prepare('INSERT INTO schema_migrations VALUES(3,?)').run(Date.now());
        }
        db.exec('COMMIT');
    }
    catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}
