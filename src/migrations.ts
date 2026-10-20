import type { DatabaseSync } from 'node:sqlite';
export function migrate(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, at INTEGER NOT NULL)`);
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
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
