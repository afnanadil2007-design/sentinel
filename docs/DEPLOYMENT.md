# Deploying Sentinel to a Linux VM

Status: performed on 16 December 2026, on an Azure `Standard_B2ats_v2` VM running Ubuntu 24.04. Installing, upgrading, Telegram alerts, the hourly backup, a process kill, a reboot, and deallocating and starting the VM again were checked on that machine. [VERIFICATION.md](VERIFICATION.md) has the results. A rollback has been applied only in a scratch directory (`SENTINEL_DEPLOY_ROOT`). The network resources for that run were created one at a time, so the `az vm create` command below is a shorter equivalent that has not been run as written. Check each `az` command against `az <command> --help`.

## What gets installed

| Piece | Where | Notes |
|---|---|---|
| Node.js 22.23.2 | `/opt/node-v22.23.2`, linked as `/opt/node` | Pinned. Does not touch the distribution's packages. |
| Sentinel releases | `/opt/sentinel/releases/sentinel-<rev>`, `current` is a symlink | Old releases stay until you remove them. |
| Settings | `/etc/sentinel/sentinel.env`, `/etc/sentinel/monitors.json` | `root:sentinel`, 0640. Settings only. |
| Secrets | `/etc/sentinel/telegram-token`, `telegram-chat`, backup heartbeat token | Separate files, 0400, owner `sentinel`. Never in the repo or the env file. |
| Database | `/var/lib/sentinel/sentinel.db` | Directory 0700, owner `sentinel`, WAL mode, `synchronous=FULL`. |
| Backups | `/var/backups/sentinel` | Directory 0700. Hourly backups plus a `pre-<release>` backup before each install. |
| Service | `sentinel.service` | Dedicated non-root user `sentinel`, hardened, 512 MB memory cap, restarts on failure. |
| Timer | `sentinel-backup.timer` | Hourly, up to two minutes of jitter, catches up after downtime. |

The dashboard listens on `127.0.0.1:4317` and the heartbeat ingress on `127.0.0.1:4318`. Nothing listens on a public address, and the server refuses to start with a wildcard or public bind. You reach the dashboard through an SSH tunnel.

## What only you can do

These need your accounts, your money or your phone, so they are not automated.

1. Sign in to the right Azure tenant and confirm the subscription, its credit balance and its expiry. A student subscription may live in a school tenant that a plain `az login` does not show. Keep the spending limit on.
2. Choose the region and the VM size. Sentinel needs about 512 MB, so the smallest burstable size with at least 1 GiB of memory is enough. Check the monthly price in the portal before you create anything.
3. Create the bot with BotFather and keep the token and your chat id in files that only you can read.
4. Confirm that a Telegram message arrives on your phone. Sentinel can only confirm that Telegram accepted it.
5. Run the laptop-off test, the last item under "Check it works".

## Create the VM

Placeholders are in angle brackets. Run these yourself.

```bash
az login --tenant <TENANT_ID>
az account set --subscription <SUBSCRIPTION_ID>
az account show --query "{name:name, state:state}" --output table   # confirm before creating anything

az group create --name sentinel-rg --location <REGION>
az vm create --resource-group sentinel-rg --name sentinel-vm \
  --image Ubuntu2404 --size <SMALL_BURSTABLE_SIZE> \
  --admin-username <ADMIN_USER> --ssh-key-values ~/.ssh/<KEY>.pub \
  --os-disk-size-gb 30 --storage-sku StandardSSD_LRS --nsg-rule NONE
```

`Ubuntu2404` is an image alias. If it is not accepted, `az vm image list --output table` shows the current ones. `--nsg-rule NONE` creates the network security group without an inbound rule. Then allow SSH from your own address only:

```bash
az network nsg list --resource-group sentinel-rg --output table     # note the group's name
az network nsg rule create --resource-group sentinel-rg --nsg-name <NSG_NAME> \
  --name ssh-from-owner --priority 100 --direction Inbound --access Allow --protocol Tcp \
  --source-address-prefixes <YOUR_PUBLIC_IP>/32 --destination-port-ranges 22
```

Add no other inbound rule. Port 4317 and 4318 stay closed on purpose. If your home address changes, update that one rule.

Before the first connection, read the VM's host key through Azure and add it to your `known_hosts`. Otherwise SSH trusts whichever key answers first.

```bash
az vm run-command invoke --resource-group sentinel-rg --name sentinel-vm \
  --command-id RunShellScript --scripts 'cat /etc/ssh/ssh_host_ed25519_key.pub'
```

Log in with `ssh <ADMIN_USER>@<VM_PUBLIC_IP>`, apply system updates the usual way and turn off root login over SSH:

```bash
echo 'PermitRootLogin no' | sudo tee /etc/ssh/sshd_config.d/10-sentinel-no-root.conf
sudo sshd -t && sudo systemctl reload ssh
```

The dashboard tunnel needs local port forwarding and nothing else, so turn the other kinds off. Keep this session open until you have confirmed that a new one can still log in and open the tunnel:

```bash
printf '%s\n' 'AllowTcpForwarding local' 'AllowAgentForwarding no' 'AllowStreamLocalForwarding no' 'X11Forwarding no' \
  | sudo tee /etc/ssh/sshd_config.d/20-sentinel-forwarding.conf
sudo sshd -t && sudo systemctl reload ssh
```

## Build and install

On your laptop, from a clean checkout of the commit you want to run:

```bash
nvm use
npm ci --ignore-scripts --no-audit --no-fund
deploy/package.sh                       # writes releases/sentinel-<rev>.tar.gz and a .sha256 file
```

`package.sh` refuses a tree with uncommitted tracked changes, so a release always matches a commit. The tarball holds the compiled server, the web assets, the deploy files and `package.json`. There are no runtime dependencies, so there is no `node_modules`.

Copy the release and the three scripts you need before anything is installed:

```bash
scp releases/sentinel-<rev>.tar.gz releases/sentinel-<rev>.tar.gz.sha256 \
    deploy/install.sh deploy/install-node.sh <ADMIN_USER>@<VM_PUBLIC_IP>:
```

On the VM:

```bash
sudo ./install-node.sh                  # dry run: prints what it would download and verify
sudo ./install-node.sh --apply
sudo ./install.sh sentinel-<rev>.tar.gz           # dry run first
sudo ./install.sh --apply sentinel-<rev>.tar.gz
```

`install-node.sh` checks the download against the SHA-256 published in nodejs.org's `SHASUMS256.txt`, which I fetched over HTTPS. That proves the download matches the published list. It does not check the GPG signature. If your threat model needs that, verify `SHASUMS256.txt.asc` as well.

`install.sh` verifies the tarball checksum, rejects any path that would leave the release directory, creates the `sentinel` user and the directories, unpacks the release, leaves existing configuration alone, takes a backup if a database already exists, switches `current` atomically, installs and enables the units, and health-checks the service. On a first install no operator exists yet, so it stops and prints the command to create one instead of starting a service nobody can sign in to:

```bash
sudo -u sentinel env SENTINEL_DB=/var/lib/sentinel/sentinel.db \
  /opt/node/bin/node /opt/sentinel/current/build/scripts/auth.js create <USERNAME> operator
sudo systemctl start sentinel
```

The password is typed at a hidden prompt, so use `ssh -t` if you are running this through one command. Edit `/etc/sentinel/sentinel.env` and `/etc/sentinel/monitors.json` for the hosts you want to watch. `SENTINEL_ALLOWED_HOSTS` is worth setting to exactly those hosts. Restart with `sudo systemctl restart sentinel` after any change.

## Reach the dashboard

```bash
ssh -N -L 4317:127.0.0.1:4317 <ADMIN_USER>@<VM_PUBLIC_IP>
```

Then open http://127.0.0.1:4317 and sign in. Closing the tunnel closes the door. Jobs on the VM report to `http://127.0.0.1:4318/hb/<monitor-id>`. Jobs elsewhere cannot reach the ingress, because it is not exposed. If you later want that, put a TLS-terminating proxy in front of the ingress port only, add exactly one NSG rule for it, and set `SENTINEL_HEARTBEAT_HOSTS` to its host name. That setup is not part of the default and has not been built or tested.

## Telegram alerts

On your laptop, with the token never in a command line or shell history:

```bash
umask 077
read -rs -p "Bot token: " t && printf '%s\n' "$t" > telegram-token && unset t; echo
# send any message to your bot in Telegram, then find your chat id without putting the token in argv:
curl -fsS --config <(printf 'url = "https://api.telegram.org/bot%s/getUpdates"\n' "$(cat telegram-token)") | python3 -m json.tool | grep '"id"'
printf '%s\n' <CHAT_ID> > telegram-chat
scp telegram-token telegram-chat <ADMIN_USER>@<VM_PUBLIC_IP>:
```

On the VM, move them into place and lock them down:

```bash
sudo install -o sentinel -g sentinel -m 0400 telegram-token telegram-chat /etc/sentinel/
shred -u telegram-token telegram-chat
```

Sentinel queues alerts for live monitors before a bot exists, and once one is configured it sends everything queued in the last 24 hours. If the machine has already had incidents, look at the Notifications page first. To discard what is waiting:

```bash
sudo -u sentinel /opt/node/bin/node --no-warnings -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
const r = db.prepare("UPDATE outbox SET state = ?, lease_until = 0, last_error = ?, updated_at = ? WHERE state IN (?, ?)")
  .run("expired", "Discarded by the operator before delivery was enabled.", Date.now(), "pending", "sending");
console.log(r.changes + " queued alerts discarded");
' /var/lib/sentinel/sentinel.db
```

Then uncomment `SENTINEL_TELEGRAM_TOKEN_FILE` and `SENTINEL_TELEGRAM_CHAT_FILE` in the env file and restart. Sentinel refuses to start if one file exists without the other, or if a file is readable by anyone else. On the Notifications page, send a test message. The outbox shows queued, sent and failed rows, so a refused message is visible with its reason and its attempt count. Delete both local copies on your laptop when you are done, and revoke the token in BotFather if either file might have leaked. Do not reuse a bot token from an older project.

## Hourly backup

The timer is enabled by `install.sh`. To see it working:

```bash
systemctl list-timers sentinel-backup.timer
sudo systemctl start sentinel-backup.service        # run one now
sudo ls -l /var/backups/sentinel
journalctl -u sentinel-backup.service -n 20 --no-pager
```

To have a missed backup raise an incident, create a heartbeat monitor named "Sentinel hourly backup" in the dashboard (one hour, 15 minutes of grace), write its token to `/etc/sentinel/backup-hb-token` (0400, owner `sentinel`), and enable the two commented `SENTINEL_HEARTBEAT_*` lines in the env file. Restore into a new path with `npm run restore` or `node /opt/sentinel/current/build/scripts/restore.js`, as described in [OPERATIONS.md](OPERATIONS.md). Practice a restore once while nothing is wrong. Seventy-two hourly files cover three days. Copy a backup off the machine now and then, since a backup on the same disk does not survive the disk.

## Upgrade and roll back

Build a new tarball and run `install.sh --apply` again. It takes `pre-<release>-<time>.db` first, records the previous release and the backup in `/var/lib/sentinel/last-deploy.txt`, and switches `current`.

```bash
sudo /opt/sentinel/current/deploy/rollback.sh                     # dry run
sudo /opt/sentinel/current/deploy/rollback.sh --apply             # code only
sudo /opt/sentinel/current/deploy/rollback.sh --apply --restore-db
```

Use `--restore-db` if the new release changed the schema. The old code refuses a newer schema by design, so it cannot run against the upgraded database. This option moves the database in use into `/var/lib/sentinel/rolled-back-<time>-<pid>/`, restores the pre-deploy backup in its place and keeps everything that happened after the upgrade in the moved folder. Nothing is deleted.

## Check it works

```bash
systemctl is-active sentinel sentinel-backup.timer
curl -fsS http://127.0.0.1:4317/api/health          # {"ok":true,"schema":3}
journalctl -u sentinel -n 30 --no-pager
```

Four checks are worth doing once, by hand:

1. Kill the process with `sudo systemctl kill -s KILL sentinel`. systemd should bring it back within a few seconds, and the database should still open. On the VM above it was answering again after six seconds.
2. Stop a heartbeat sender on purpose and watch an incident open after the interval plus grace, then close when it resumes.
3. Reboot once with `sudo systemctl reboot`. The service and the backup timer should both come back without you.
4. Shut your laptop down and have the VM notice a missed job and message your phone without it. [DEMO.md](DEMO.md#laptop-off-test) has a 27-minute version that runs itself.

## Power and cost

A running VM costs money every hour, and a stopped one that is not deallocated does too. Deallocating ends the compute charge, though the disk and a static public IP are still billed. `deploy/azure.sh` does this with a backup first and brings the VM back later: see [On-demand Azure operation](../README.md#on-demand-azure-operation) and the [pause and resume checklist](OPERATIONS.md#pausing-and-resuming-the-azure-vm). A deallocated machine does not monitor anything, and its heartbeats will be missed.

Use a static public IP if you intend to do this. A dynamic address can change on every start, and your SSH configuration and host key pin are tied to it.

To remove everything Sentinel created, delete the one resource group with `az group delete --name sentinel-rg`. That deletes the VM and its disk, so copy any backup you want first. Run it yourself after checking `az resource list --resource-group sentinel-rg`.

## Older services

The older JARVIS and Growth Engine services were stopped or disabled, not deleted. Their source, history, volumes and backups are untouched, and the owner's private notes list the exact commands that re-enable each one. Nothing from them runs on the Sentinel VM.

## Known gaps

The unit file is hardened (`systemd-analyze security` scores it 1.3 OK offline), but `MemoryDenyWriteExecute` is off because V8 needs executable memory for its JIT. SQLite on a single VM disk is not highly available. There is one VM, one disk and one process, and an Azure outage is an outage of Sentinel. A monitor running on the machine it watches cannot report that the machine is gone. Watching Sentinel from a second place would cover that, and it is not built.
