import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, mkdirSync, copyFileSync, constants, chmodSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export function restoreFile(source: string, target: string): void {
    if ([target, `${target}-wal`, `${target}-shm`].some(existsSync))
        throw new Error('Restore target and its WAL/SHM files must not exist. Stop Sentinel and choose a new target.');
    const manifest = JSON.parse(readFileSync(`${source}.json`, 'utf8')) as {
        format: number;
        schema: number;
        sha256: string;
    };
    if (manifest.format !== 1 || ![1, 2, 3].includes(manifest.schema) || createHash('sha256').update(readFileSync(source)).digest('hex') !== manifest.sha256)
        throw new Error('Backup checksum or format does not match.');
    const db = new DatabaseSync(source, { readOnly: true });
    try {
        if ((db.prepare('PRAGMA integrity_check').get() as {
            integrity_check: string;
        }).integrity_check !== 'ok')
            throw new Error('Backup integrity check failed.');
        if ((db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
            version: number;
        }).version !== manifest.schema)
            throw new Error('Unsupported backup schema.');
    }
    finally {
        db.close();
    }
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    copyFileSync(source, target, constants.COPYFILE_EXCL);
    chmodSync(target, 0o600);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (!process.argv[2] || !process.argv[3])
        throw new Error('Usage: npm run restore -- backup.db NEW-target.db (server stopped).');
    restoreFile(resolve(process.argv[2]), resolve(process.argv[3]));
    console.log('Restore verified and copied to the new target.');
}
