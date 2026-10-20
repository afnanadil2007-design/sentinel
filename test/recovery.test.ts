import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {rmSync,appendFileSync} from 'node:fs';
import {fixture} from './helpers.js';
import {Store} from '../src/store.js';
import {backupFile} from '../scripts/backup.js';
import {restoreFile} from '../scripts/restore.js';
test('backup/restore preserves incidents and rejects overwrite or checksum corruption',async t=>{
  const f=fixture();t.after(f.cleanup);const snapshot=join(f.dir,'backup.db'),target=join(f.dir,'restored.db');
  await backupFile(f.path,snapshot);restoreFile(snapshot,target);
  const restored=new Store(target);assert.equal(restored.incident(f.incident.id)?.title,f.incident.title);restored.close();
  assert.throws(()=>restoreFile(snapshot,target),/must not exist/);
  appendFileSync(snapshot,'corruption');assert.throws(()=>restoreFile(snapshot,join(f.dir,'corrupt.db')),/checksum/);
});
