import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from './spawn-helpers.js';

// deploy/azure.sh is run for real. Only `az` and `ssh` are replaced, by scripts that log their arguments.
const script = join(root, 'deploy/azure.sh');
const SUB = '00000000-0000-0000-0000-000000000001';
const VM_ID = `/subscriptions/${SUB}/resourceGroups/sentinel-rg/providers/Microsoft.Compute/virtualMachines/sentinel-vm`;

function world(t: { after(fn: () => void): void }, options: { power?: string; after?: string; vmId?: string; subName?: string; sshExit?: number } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-azure-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const log = join(dir, 'calls.log'), power = join(dir, 'power');
    writeFileSync(log, '');
    writeFileSync(power, `PowerState/${options.power ?? 'running'}`);
    const az = `#!/usr/bin/env bash
printf 'az %s\\n' "$*" >> '${log}'
case "$1 $2" in
  'account show') echo '${SUB}|${options.subName ?? 'Example Subscription'}|Enabled' ;;
  'vm show') ${options.vmId === '' ? "echo 'ResourceNotFound' >&2; exit 3" : `echo '${options.vmId ?? VM_ID}'`} ;;
  'vm get-instance-view') cat '${power}' ;;
  'vm start') printf '%s' 'PowerState/${options.after ?? 'running'}' > '${power}' ;;
  'vm deallocate') printf '%s' 'PowerState/${options.after ?? 'deallocated'}' > '${power}' ;;
  *) echo "unexpected az call: $*" >&2; exit 99 ;;
esac
`;
    const ssh = `#!/usr/bin/env bash
printf 'ssh %s\\n' "$*" >> '${log}'
cat > /dev/null
exit ${options.sshExit ?? 0}
`;
    for (const [name, body] of [['az', az], ['ssh', ssh]] as const) { writeFileSync(join(dir, name), body); chmodSync(join(dir, name), 0o755); }
    const config = join(dir, 'azure.env');
    writeFileSync(config, '# comment\nAZURE_SUBSCRIPTION=Example Subscription\nAZURE_RESOURCE_GROUP=sentinel-rg\nAZURE_VM=sentinel-vm\nSSH_HOST=sentinel-vm\n');
    const run = (args: string[], env: Record<string, string> = {}) => spawnSync('bash', [script, ...args], {
        encoding: 'utf8', timeout: 30_000, input: '',
        env: { PATH: `${dir}:${process.env.PATH ?? ''}`, HOME: dir, SENTINEL_AZURE_ENV: config, SENTINEL_AZURE_POLL_SECONDS: '0', ...env },
    });
    const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const changes = () => calls().filter(line => /^az vm (start|deallocate|stop|create|delete|restart|update)/.test(line) || /^az (group|disk|network|resource) /.test(line));
    return { dir, config, run, calls, changes, power: () => readFileSync(power, 'utf8') };
}

test('status reports the power state Azure returns and changes nothing', t => {
    for (const [state, words] of [['running', /running/], ['deallocated', /deallocated/], ['stopped', /stopped, not deallocated/]] as const) {
        const w = world(t, { power: state });
        const r = w.run(['status']);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, words);
        assert.deepEqual(w.changes(), []);
    }
});
test('start starts the configured VM, in the configured subscription, and confirms it is running', t => {
    const w = world(t, { power: 'deallocated' });
    const r = w.run(['start']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(w.changes(), [`az vm start --subscription ${SUB} --resource-group sentinel-rg --name sentinel-vm --only-show-errors --output none`]);
    assert.equal(w.power(), 'PowerState/running');
    assert.match(r.stdout, /running/);
});
test('start on a running VM does nothing', t => {
    const w = world(t, { power: 'running' });
    const r = w.run(['start']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /already running/);
    assert.deepEqual(w.changes(), []);
});
test('stop takes a backup on the VM first, then deallocates and confirms it', t => {
    const w = world(t, { power: 'running' });
    const r = w.run(['stop']);
    assert.equal(r.status, 0, r.stderr);
    const backup = w.calls().findIndex(line => /^ssh .*systemctl start sentinel-backup\.service/.test(line));
    const deallocate = w.calls().findIndex(line => line.startsWith('az vm deallocate '));
    assert.ok(backup >= 0 && deallocate > backup, w.calls().join('\n'));
    assert.deepEqual(w.changes(), [`az vm deallocate --subscription ${SUB} --resource-group sentinel-rg --name sentinel-vm --only-show-errors --output none`]);
    assert.equal(w.power(), 'PowerState/deallocated');
});
test('stop on a deallocated VM does nothing', t => {
    const w = world(t, { power: 'deallocated' });
    const r = w.run(['stop']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /already deallocated/);
    assert.deepEqual(w.changes(), []);
    assert.ok(!w.calls().some(line => line.startsWith('ssh ')));
});
test('stop on a VM that is stopped but still billed deallocates it without needing SSH', t => {
    const w = world(t, { power: 'stopped', sshExit: 255 });
    const r = w.run(['stop']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(w.power(), 'PowerState/deallocated');
    assert.ok(!w.calls().some(line => line.startsWith('ssh ')));
});
test('a failed backup leaves the VM running, unless the owner passes --no-backup', t => {
    const w = world(t, { power: 'running', sshExit: 255 });
    const refused = w.run(['stop']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--no-backup/);
    assert.deepEqual(w.changes(), []);
    assert.equal(w.power(), 'PowerState/running');
    const forced = w.run(['stop', '--no-backup']);
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(w.power(), 'PowerState/deallocated');
});
test('a VM that is only stopped after the deallocate call is reported as a failure', t => {
    const w = world(t, { power: 'running', after: 'stopped' });
    const r = w.run(['stop']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not deallocated/);
});
test('a VM that does not exist is an error; nothing is created in its place', t => {
    const w = world(t, { vmId: '' });
    for (const command of ['start', 'stop', 'status']) {
        const r = w.run([command]);
        assert.equal(r.status, 3, command);
        assert.match(r.stderr, /No VM named sentinel-vm/);
    }
    assert.deepEqual(w.changes(), []);
});
test('a lookup that answers with a different resource is refused before anything changes', t => {
    for (const vmId of [VM_ID.replace('sentinel-rg', 'someone-elses-rg'), VM_ID.replace(/sentinel-vm$/, 'production-db'), VM_ID.replace(SUB, '00000000-0000-0000-0000-000000000009')]) {
        const w = world(t, { power: 'running', vmId });
        const r = w.run(['stop', '--no-backup']);
        assert.equal(r.status, 3, vmId);
        assert.deepEqual(w.changes(), []);
    }
});
test('a subscription that is not the configured one is refused', t => {
    const w = world(t, { power: 'deallocated', subName: 'Pay-As-You-Go' });
    const r = w.run(['start']);
    assert.equal(r.status, 3);
    assert.match(r.stderr, /subscription/i);
    assert.deepEqual(w.changes(), []);
});
test('missing or malformed configuration is a usage error that points at the example file', t => {
    const w = world(t);
    const missing = w.run(['status'], { SENTINEL_AZURE_ENV: join(w.dir, 'nope.env') });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /azure\.env\.example/);
    writeFileSync(w.config, 'AZURE_SUBSCRIPTION=Example Subscription\nAZURE_RESOURCE_GROUP=sentinel-rg\n');
    assert.equal(w.run(['status']).status, 2);
    assert.equal(w.run(['explode']).status, 2);
    assert.equal(w.run([]).status, 2);
    assert.deepEqual(w.calls(), []);
});
test('the configuration file is read as data and never executed', t => {
    const w = world(t);
    writeFileSync(w.config, `AZURE_SUBSCRIPTION=Example Subscription\nAZURE_RESOURCE_GROUP=sentinel-rg\nAZURE_VM=sentinel-vm\nSSH_HOST=$(touch ${join(w.dir, 'pwned')})\n`);
    const r = w.run(['status']);
    assert.equal(r.status, 2);
    assert.throws(() => readFileSync(join(w.dir, 'pwned')));
});
test('connect opens only the loopback dashboard tunnel and needs no Azure call', t => {
    const w = world(t);
    const r = w.run(['connect']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(w.calls(), ['ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4317:127.0.0.1:4317 sentinel-vm']);
    assert.match(r.stdout, /http:\/\/127\.0\.0\.1:4317/);
});
test('closing the tunnel with Ctrl-C is not reported as a failure', t => {
    const w = world(t);
    // ssh exits 255 when interrupted, and the interrupt reaches the script too.
    writeFileSync(join(w.dir, 'ssh'), '#!/usr/bin/env bash\nkill -INT "$PPID"\nexit 255\n');
    const r = w.run(['connect']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Tunnel closed/);
    assert.equal(r.stderr, '');
});
test('health fails with its own exit code when the VM cannot be reached', t => {
    const w = world(t, { sshExit: 255 });
    const r = w.run(['health']);
    assert.equal(r.status, 4);
    assert.match(r.stderr, /Could not reach/);
    assert.deepEqual(w.changes(), []);
});
test('the example configuration holds placeholders only', () => {
    const example = readFileSync(join(root, 'deploy/azure.env.example'), 'utf8');
    for (const key of ['AZURE_SUBSCRIPTION', 'AZURE_RESOURCE_GROUP', 'AZURE_VM', 'SSH_HOST']) assert.match(example, new RegExp(`^${key}=`, 'm'));
    assert.ok(!/\b\d{1,3}(\.\d{1,3}){3}\b/.test(example.replace(/127\.0\.0\.1/g, '')), 'no IP address');
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(example), 'no subscription id');
});
