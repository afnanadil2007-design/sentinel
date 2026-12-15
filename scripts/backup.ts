import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export async function backupFile(source: string, target: string): Promise<string> {
    if (!existsSync(source) || existsSync(target) || existsSync(`${target}.json`))
        throw new Error('Source must exist; backup and manifest targets must be new.');
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(source, { readOnly: true });
    try {
        const integrity = db.prepare('PRAGMA integrity_check').get() as {
            integrity_check: string;
        };
        if (integrity.integrity_check !== 'ok')
            throw new Error('Source integrity check failed.');
        const schema = (db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
            version: number;
        }).version;
        if (![1, 2, 3].includes(schema))
            throw new Error('Unsupported source schema.');
        await backup(db, target);
        chmodSync(target, 0o600);
        const sha256 = createHash('sha256').update(readFileSync(target)).digest('hex');
        writeFileSync(`${target}.json`, JSON.stringify({ format: 1, schema, createdAt: new Date().toISOString(), sha256 }, null, 2), { mode: 0o600 });
        return sha256;
    }
    finally {
        db.close();
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const source = resolve(process.argv[2] ?? 'data/sentinel.db');
    const target = resolve(process.argv[3] ?? `data/backups/sentinel-${Date.now()}.db`);
    await backupFile(source, target);
    console.log(`Backup and checksum manifest written: ${target}`);
}
