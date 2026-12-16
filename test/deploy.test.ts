import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { createMonitor, defaultEgress } from '../src/monitors.js';
import { root } from './spawn-helpers.js';

const hasGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root }).status === 0;
// The packaging script reads the commit, so these tests need a git checkout (a tracked-files ZIP export has none).
const gitTest = (name: string, fn: (t: { after(fn: () => void): void }) => void) => test(name, { skip: hasGit ? false : 'needs a git checkout' }, fn);
const sh = (cmd: string, args: string[], env: Record<string, string> = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', ...env } });
const unit = readFileSync(join(root, 'deploy/sentinel.service'), 'utf8');

function layout(t: { after(fn: () => void): void }) {
    const base = mkdtempSync(join(tmpdir(), 'sentinel-deploy-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const fake = join(base, 'root'), out = join(base, 'out');
    mkdirSync(fake); mkdirSync(out);
    const env = { SENTINEL_DEPLOY_ROOT: fake, SENTINEL_NODE: process.execPath };
    const pack = (name: string) => {
        const r = sh('bash', [join(root, 'deploy/package.sh'), '--allow-dirty', out], { SENTINEL_PACKAGE_SKIP_BUILD: '1', SENTINEL_PACKAGE_NAME: name, HOME: base });
        assert.equal(r.status, 0, r.stderr);
        return join(out, `${name}.tar.gz`);
    };
    const install = (tarball: string, ...flags: string[]) => sh('bash', [join(root, 'deploy/install.sh'), ...flags, tarball], env);
    const rollback = (...flags: string[]) => sh('bash', [join(root, 'deploy/rollback.sh'), ...flags], env);
    const p = (...parts: string[]) => join(fake, ...parts);
    return { base, fake, out, env, pack, install, rollback, p, current: () => realpathSync(p('opt/sentinel/current')) };
}

test('the unit file is hardened, runs as a dedicated user, keeps state in one directory and holds no secret', () => {
    for (const line of ['User=sentinel', 'Group=sentinel', 'NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes', 'CapabilityBoundingSet=', 'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX',
        'StateDirectory=sentinel', 'StateDirectoryMode=0700', 'Restart=on-failure', 'EnvironmentFile=/etc/sentinel/sentinel.env', 'TimeoutStopSec=20', 'UMask=0077'])
        assert.ok(unit.split('\n').includes(line), line);
    assert.ok(!/MemoryDenyWriteExecute=yes/.test(unit), 'would break the V8 JIT; the reason is documented in the unit');
    assert.ok(!/(token|password|secret)=/i.test(unit.replace(/#.*$/gm, '')));
    assert.match(unit, /ExecStart=\/opt\/node\/bin\/node \/opt\/sentinel\/current\/build\/src\/main\.js/);
    const env = readFileSync(join(root, 'deploy/sentinel.env.example'), 'utf8');
    assert.match(env, /^SENTINEL_HOST=127\.0\.0\.1$/m, 'the dashboard binds to loopback only');
    assert.match(env, /^SENTINEL_HEARTBEAT_HOST=127\.0\.0\.1$/m);
    assert.ok(!/^SENTINEL_(PUBLIC_ORIGIN|TELEGRAM_[A-Z_]+)=/m.test(env), 'optional settings stay commented out by default');
    assert.ok(!/0\.0\.0\.0|::/.test(env.replace(/#.*$/gm, '')));
});
gitTest('dry run prints a plan and changes nothing', t => {
    const f = layout(t);
    const tarball = f.pack('sentinel-test1');
    const result = f.install(tarball);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /would run:/);
    assert.deepEqual(readdirSync(f.fake), [], 'nothing was created');
});
gitTest('install lays out releases, protects state and config, and is idempotent without overwriting configuration', t => {
    const f = layout(t);
    const tarball = f.pack('sentinel-test1');
    const first = f.install(tarball, '--apply');
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.equal(basename(f.current()), 'sentinel-test1');
    assert.equal(lstatSync(f.p('opt/sentinel/current')).isSymbolicLink(), true);
    assert.equal(statSync(f.p('var/lib/sentinel')).mode & 0o777, 0o700);
    assert.equal(statSync(f.p('var/backups/sentinel')).mode & 0o777, 0o700);
    assert.equal(statSync(f.p('etc/sentinel')).mode & 0o777, 0o750);
    assert.equal(statSync(f.p('etc/sentinel/sentinel.env')).mode & 0o777, 0o640);
    assert.equal(statSync(f.p('var/lib/sentinel/last-deploy.txt')).mode & 0o777, 0o600);
    const release = f.p('opt/sentinel/releases/sentinel-test1');
    for (const needed of ['build/src/main.js', 'build/scripts/backup.js', 'web/index.html', 'web/styles/live.css', 'package.json', 'REVISION', 'deploy/sentinel.service'])
        assert.ok(existsSync(join(release, needed)), needed);
    for (const absent of ['build/test', 'deploy/package.sh', 'node_modules', '.git', 'data', 'evidence']) assert.ok(!existsSync(join(release, absent)), `${absent} must not ship`);
    assert.ok(!readdirSync(join(release, 'web')).some(n => n.endsWith('.ts')), 'no TypeScript source ships');
    // Hand-edited configuration survives a second run, and the second run reuses the unpacked release.
    writeFileSync(f.p('etc/sentinel/sentinel.env'), 'SENTINEL_MODE=cloud\n# edited by the owner\n');
    const second = f.install(tarball, '--apply');
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /already unpacked; reusing it/);
    assert.match(readFileSync(f.p('etc/sentinel/sentinel.env'), 'utf8'), /edited by the owner/);
    assert.match(second.stdout, /exists; left as it is/);
});
gitTest('install refuses a tampered tarball, a missing checksum and a path that escapes the release directory', t => {
    const f = layout(t);
    const tarball = f.pack('sentinel-test1');
    writeFileSync(`${tarball}.sha256`, '0'.repeat(64) + '  sentinel-test1.tar.gz\n');
    const tampered = f.install(tarball, '--apply');
    assert.notEqual(tampered.status, 0);
    assert.match(tampered.stderr, /Checksum mismatch/);
    const bare = join(f.out, 'bare.tar.gz');
    writeFileSync(bare, '');
    assert.match(f.install(bare, '--apply').stderr, /Checksum file not found/);
    // A well-formed tarball that tries to write outside its directory.
    const evil = join(f.base, 'evil');
    mkdirSync(join(evil, 'sentinel-evil'), { recursive: true });
    writeFileSync(join(evil, 'sentinel-evil/ok'), 'x');
    const tar = join(f.out, 'sentinel-evil.tar.gz');
    assert.equal(sh('tar', ['-czf', tar, '-C', evil, '--transform', 's,^sentinel-evil/ok,sentinel-evil/../../escape,', 'sentinel-evil/ok']).status, 0);
    assert.equal(sh('sh', ['-c', `cd ${f.out} && sha256sum sentinel-evil.tar.gz > sentinel-evil.tar.gz.sha256`]).status, 0);
    const refused = f.install(tar, '--apply');
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /unsafe or unexpected path/);
    assert.ok(!existsSync(f.p('opt/sentinel/current')), 'nothing was installed');
    assert.ok(!existsSync(join(f.fake, 'escape')));
});
type Layout = ReturnType<typeof layout>;
/** Release 1 with a live database holding one monitor, then an upgrade to release 2, then one more change made after the upgrade. */
function upgraded(f: Layout) {
    assert.equal(f.install(f.pack('sentinel-test1'), '--apply').status, 0);
    const store = new Store(f.p('var/lib/sentinel/sentinel.db'));
    createMonitor(store, { name: 'Before upgrade', kind: 'heartbeat', intervalMs: 60_000 }, { actor: 'op', now: Date.now(), egress: defaultEgress() });
    store.close();
    const upgrade = f.install(f.pack('sentinel-test2'), '--apply');
    assert.equal(upgrade.status, 0, upgrade.stdout + upgrade.stderr);
    const record = Object.fromEntries(readFileSync(f.p('var/lib/sentinel/last-deploy.txt'), 'utf8').trim().split('\n').map(l => l.split('=') as [string, string]));
    const live = new Store(f.p('var/lib/sentinel/sentinel.db'));
    createMonitor(live, { name: 'After upgrade', kind: 'heartbeat', intervalMs: 60_000 }, { actor: 'op', now: Date.now(), egress: defaultEgress() });
    live.close();
    return record;
}
const names = (path: string, t: { after(fn: () => void): void }) => { const s = new Store(path); t.after(() => s.close()); return s.monitorsByMode('configured').map(m => m.name).sort(); };
gitTest('upgrade takes a pre-deploy backup and records the previous release', t => {
    const f = layout(t);
    const record = upgraded(f);
    assert.equal(basename(f.current()), 'sentinel-test2');
    assert.match(record.PREVIOUS!, /sentinel-test1$/);
    assert.match(record.CURRENT!, /sentinel-test2$/);
    assert.ok(record.BACKUP && existsSync(record.BACKUP) && existsSync(`${record.BACKUP}.json`), 'a pre-deploy backup and its manifest exist');
    assert.match(basename(record.BACKUP!), /^pre-sentinel-test2-/);
    assert.deepEqual(names(record.BACKUP!, t), ['Before upgrade'], 'the backup is the state before the upgrade');
});
gitTest('a code-only rollback returns to the previous release and leaves the database alone; a dry run changes nothing', t => {
    const f = layout(t);
    upgraded(f);
    const dry = f.rollback();
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /would point/);
    assert.equal(basename(f.current()), 'sentinel-test2');
    const code = f.rollback('--apply');
    assert.equal(code.status, 0, code.stdout + code.stderr);
    assert.equal(basename(f.current()), 'sentinel-test1');
    assert.equal(readdirSync(f.p('var/lib/sentinel')).filter(n => n.startsWith('rolled-back-')).length, 0);
    assert.deepEqual(names(f.p('var/lib/sentinel/sentinel.db'), t), ['After upgrade', 'Before upgrade']);
    // Installing the same release again straight after is allowed and takes its own backup.
    assert.equal(f.install(join(f.out, 'sentinel-test2.tar.gz'), '--apply').status, 0);
    assert.equal(basename(f.current()), 'sentinel-test2');
});
gitTest('rollback with --restore-db restores the pre-deploy state and keeps whatever was in use, moved aside', t => {
    const f = layout(t);
    upgraded(f);
    const result = f.rollback('--apply', '--restore-db');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(basename(f.current()), 'sentinel-test1');
    assert.deepEqual(names(f.p('var/lib/sentinel/sentinel.db'), t), ['Before upgrade'], 'restored to the pre-deploy state');
    const aside = readdirSync(f.p('var/lib/sentinel')).filter(n => n.startsWith('rolled-back-'));
    assert.equal(aside.length, 1);
    assert.deepEqual(names(f.p('var/lib/sentinel', aside[0]!, 'sentinel.db'), t), ['After upgrade', 'Before upgrade'], 'nothing that happened after the upgrade was destroyed');
});
gitTest('rollback refuses when there is nothing to roll back to', t => {
    const f = layout(t);
    assert.equal(f.install(f.pack('sentinel-test1'), '--apply').status, 0);
    const result = f.rollback('--apply');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no previous release/);
    assert.equal(basename(f.current()), 'sentinel-test1');
    assert.equal(readlinkSafe(f.p('opt/sentinel/current')).endsWith('sentinel-test1'), true);
});
// On a real host every command is run through /opt/sentinel/current, which is a symlink to the release.
function installed(f: Layout) {
    assert.equal(f.install(f.pack('sentinel-test1'), '--apply').status, 0);
    const db = f.p('var/lib/sentinel/sentinel.db');
    new Store(db).close();
    return { db, backups: f.p('var/backups/sentinel'), current: (...parts: string[]) => f.p('opt/sentinel/current', ...parts) };
}
gitTest('account, backup and restore commands work when run through the current symlink', t => {
    const f = layout(t);
    const host = installed(f);
    const node = (script: string, args: string[], input = '') => spawnSync(process.execPath, [host.current('build/scripts', script), ...args], { encoding: 'utf8', timeout: 60_000, input, env: { PATH: process.env.PATH ?? '', SENTINEL_DB: host.db } });
    const created = node('auth.js', ['create', 'owner', 'operator'], 'a long test passphrase\n');
    assert.equal(created.status, 0, created.stderr);
    assert.match(node('auth.js', ['list']).stdout, /^owner\toperator$/m, 'the account was really created');
    const target = join(host.backups, 'manual.db');
    const backedUp = node('backup.js', [host.db, target]);
    assert.equal(backedUp.status, 0, backedUp.stderr);
    assert.ok(existsSync(target) && existsSync(`${target}.json`), 'the backup and its manifest were really written');
    const restored = f.p('var/lib/sentinel/restored.db');
    const restore = node('restore.js', [target, restored]);
    assert.equal(restore.status, 0, restore.stderr);
    assert.ok(existsSync(restored), 'the database was really restored');
});
gitTest('the hourly job writes a real backup when started the way systemd starts it', t => {
    const host = installed(layout(t));
    const run = spawnSync(host.current('deploy/backup-run.sh'), [], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', SENTINEL_DB: host.db, SENTINEL_BACKUP_DIR: host.backups, SENTINEL_NODE: process.execPath } });
    assert.equal(run.status, 0, run.stderr);
    const files = readdirSync(host.backups);
    assert.equal(files.filter(n => /^hourly-.*\.db$/.test(n)).length, 1, 'a backup file exists');
    assert.equal(files.filter(n => /^hourly-.*\.db\.json$/.test(n)).length, 1, 'its manifest exists');
});
gitTest('the hourly job fails, prunes nothing and claims nothing if no backup file appears', t => {
    const host = installed(layout(t));
    const older = join(host.backups, 'hourly-20200101T000000Z.db');
    writeFileSync(older, 'an older backup');
    const run = spawnSync(host.current('deploy/backup-run.sh'), [], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', SENTINEL_DB: host.db, SENTINEL_BACKUP_DIR: host.backups, SENTINEL_BACKUP_KEEP: '0', SENTINEL_NODE: '/bin/true' } });
    assert.notEqual(run.status, 0, run.stdout);
    assert.doesNotMatch(run.stdout, /Backup written/);
    assert.ok(existsSync(older), 'a run that produced nothing must not prune what is there');
});
const basename = (path: string) => path.split('/').pop()!;
const readlinkSafe = (path: string) => readlinkSync(path);
