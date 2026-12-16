# Operations

Tested with Node 22.23.2, npm 10.9.8, SQLite 3.51.3 and Chrome for the browser checks. Use `.nvmrc`. The shell's default Node 20 cannot run this application. The commands here work on a laptop and on the VM described in [DEPLOYMENT.md](DEPLOYMENT.md). On the VM, replace `npm run <script> --` with `/opt/node/bin/node /opt/sentinel/current/build/scripts/<script>.js`.

## Modes

Local mode (the default) serves a synthetic sample workspace and a demonstration role picker on loopback. Cloud mode (`SENTINEL_MODE=cloud`) has no samples and no role picker. It needs a real account, an absolute database path and a loopback or private-interface bind. Cloud mode refuses to start otherwise, and says why.

## Settings

All settings are environment variables. There is no `.env` loader. Under systemd they come from `/etc/sentinel/sentinel.env`.

| Variable | Default | Meaning |
|---|---|---|
| `SENTINEL_MODE` | `local` | `local` or `cloud`. |
| `SENTINEL_HOST`, `SENTINEL_PORT` | `127.0.0.1`, `4317` | Dashboard listener. Port 1024 to 65535. Loopback or a specific private address. Wildcard and public addresses are refused. |
| `SENTINEL_DB` | `data/sentinel.db` | Database path. Absolute in cloud mode. Never use a JARVIS or Growth Engine database. |
| `SENTINEL_CONFIG` | none | Optional file of monitors. No file means no file monitors. |
| `SENTINEL_ALLOWED_HOSTS` | any public host | Comma-separated host names or `*.suffix` patterns that monitors may target. |
| `SENTINEL_ALLOWED_PORTS` | `80,443,8080,8443` | Ports that UI-created monitors may target. File monitors may use any port but still obey the host list. |
| `SENTINEL_RETENTION_DAYS` | `30` | 7 to 365. See "Retention". |
| `SENTINEL_HEARTBEAT_PORT`, `_HOST`, `_HOSTS` | off | A second listener that serves only `POST /hb/<id>`. Same bind rules as the dashboard. `_HOSTS` lists accepted Host header values. |
| `SENTINEL_PUBLIC_ORIGIN` | none | Only for a TLS proxy in front of the dashboard. A bare `https://` origin. It turns on the Secure cookie flag. |
| `SENTINEL_TELEGRAM_TOKEN_FILE`, `_CHAT_FILE` | none | Files holding the bot token and chat id, or systemd credentials named `telegram-token` and `telegram-chat`. |

Sentinel never reads `X-Forwarded-*` headers, and it refuses to start with `NODE_USE_ENV_PROXY` set, because an environment proxy would send monitor traffic somewhere the address checks cannot see.

## Accounts

```bash
export SENTINEL_DB=/var/lib/sentinel/sentinel.db
npm run auth -- create alice operator       # or viewer. Hidden prompt; piped stdin also works, argv never carries a password
npm run auth -- list
npm run auth -- passwd alice                # revokes existing sessions
npm run auth -- disable alice
npm run auth -- revoke alice                # ends every session for alice
```

Passwords are hashed with scrypt (N 2^16, r 8, p 1) and must be 12 to 256 bytes long. Sessions are stored in the database, last 12 hours at most and expire after two idle hours. Sign-ins are rate limited per address and per account, and five failures lock an account for five minutes. Viewers can read everything and change nothing.

## Monitors

Monitors come from two places and each one is marked. A file monitor belongs to the file: edit the file and restart to change it. A monitor added in the UI belongs to the database. If you take over a file monitor in the UI, it becomes yours, and a later file entry with the same id is skipped and recorded as `config.skipped` in the audit log. There can be 50 live monitors in total.

A TLS entry in the file takes an optional `warnDays` from 1 to 90, and 14 is the default.

Editing a name, or the interval of an HTTP or TLS check, keeps the monitor's history together. Changing the target, the timeout, the TLS warning days or a heartbeat's interval or grace starts a new revision. If an incident is open, the server asks for confirmation first, because the old incident will be superseded. Old observations stay readable under the revision they belong to, and availability figures count only the current revision.

Archiving hides a monitor and stops its checks. Nothing is deleted. Heartbeat tokens can be rotated, which invalidates the old one in the same statement, or revoked.

## Scheduling and incidents

The scheduler stores each monitor's next due time and a 30-second lease. A process that dies in the middle of a probe may repeat that read after the lease expires, so exactly-once execution is not claimed for read-only checks. An HTTP or TLS incident opens after two failing results and closes after two healthy ones. A heartbeat incident opens at the first overdue observation, which happens when the current time is strictly past the last signal plus interval plus grace, and closes at the next valid signal. A paused heartbeat monitor does not go overdue. Unknown results never open or close an incident.

A step backward in the system clock cannot move a heartbeat deadline earlier or lose a signal. A clean SIGTERM or SIGINT stops new ticks, lets running requests and checks finish and closes SQLite.

## Notifications

Each incident event on a live monitor goes into a durable outbox in the same transaction that changes the incident, whether or not Telegram is configured yet. There are two events: opened (which includes a missed heartbeat) and resolved. A dispatcher sends from the outbox in order per incident. Delivery is at least once. If Telegram accepts a message and the process dies before recording that, the message may go out twice. Retries wait 30 seconds, doubling, with up to 20 percent jitter, capped at one hour, for at most eight attempts. A message not delivered within 24 hours expires. A message has the severity and monitor name, a one-line symptom, the time of the last healthy observation (for an opening) or of the recovery (for a resolution), and the episode id. It never contains the target URL, a token or an observation body.

The Notifications page shows the outbox with each row's state (`pending`, `sending`, `sent`, `failed`, `expired`), attempt count and last error. A failure is visible there, and the Overview shows a red chip with the failure count. "Send test message" queues a real message through the same path. If Telegram is not configured, the page says so and refuses a test message. Incident alerts keep queuing, and configuring a bot sends the ones from the last 24 hours. [DEPLOYMENT.md](DEPLOYMENT.md#telegram-alerts) shows how to discard them first. "Telegram accepted it" is the strongest claim Sentinel can make. Whether the message reached a phone is for you to confirm.

## Day-to-day commands

Local: `npm start` runs in the foreground and Ctrl-C stops it cleanly. On the VM:

```bash
systemctl status sentinel sentinel-backup.timer
journalctl -u sentinel -n 50 --no-pager          # add -f to follow
sudo systemctl restart sentinel                  # after editing /etc/sentinel/sentinel.env or monitors.json
curl -fsS http://127.0.0.1:4317/api/health       # {"ok":true,"schema":3}
```

To add a monitor, use Monitors, Add monitor. HTTP and TLS checks take a public URL or host name. A heartbeat monitor takes an interval and a grace period and then shows its token once. Senders are in [examples/heartbeat](../examples/heartbeat/README.md). Nothing in the repository or logs holds a heartbeat token, so a lost one can only be rotated.

## Diagnosing a state

Unknown means Sentinel has no verified result. Look at the monitor's recent observations. Common causes are a target the egress policy refuses (the observation says so and no request was sent), a DNS failure, or a monitor that has not run yet after being added or after a revision change. Unknown never opens an incident and never closes one.

Failing means a check completed and the answer was wrong: a status outside 2xx, a connection error after the destination was validated, an expired or untrusted certificate, or a certificate with no more days left than the monitor's warning threshold (14 unless you set one). The observation message carries the status, latency or reason.

Overdue (heartbeat) means no valid signal arrived before the last signal plus interval plus grace. First check that the sender is running and can reach the ingress port. Then check the token: a 401 in the sender's output means it is wrong, rotated or revoked, and a 409 means the monitor is paused. The monitor's page lists the ten most recent signals under Recent signals. A signal that arrives late still resolves the incident.

"Checker has not reported in over a minute" on the Overview means the scheduler loop has stalled. Look at `journalctl -u sentinel`. The Overview warns that the states below may be out of date.

Alerts failing: open Notifications. Each outbox row shows its state, attempts and last error. A bad token or chat id fails every row, and a network error retries on its own. Fix the files, restart the service and use "Send test message".

## Test fixtures and cleanup

The test suites create their own temporary databases and directories and remove them afterwards. Demonstration databases belong under a path you chose, for example `~/.local/share/sentinel-demo/`. Remove one only after checking its path and that no process has it open. A run of `npm run browser` regenerates tracked screenshots and result files in `evidence/`, so review `git status` before committing.

## Retention

Once an hour Sentinel removes operational noise older than the retention window: observations that never joined an incident episode, heartbeat signal rows (the newest one for each monitor stays), finished check runs, outbox rows in a final state and expired sessions. It never deletes the audit log, an incident, a proposal, an approval or an observation that an incident cites. A pass that fails is recorded and retried the next hour, and never stops monitoring. A pass that removes anything writes `retention.pruned` to the audit log with its counts. Disk use still grows with the audit log and with incidents.

## Backups and restore

Backups use the SQLite online backup API, which includes committed WAL state. Copying only the main file of a live WAL database can be inconsistent, so do not use `cp`.

```bash
npm run backup -- data/sentinel.db data/backups/snapshot.db     # new output path only
# Stop Sentinel, then restore to a NEW path:
npm run restore -- data/backups/snapshot.db data/restored.db
SENTINEL_DB=./data/restored.db npm start
```

A checksum manifest (`.json`) is written beside each backup. Restore verifies the checksum, SQLite's integrity check and that the schema is one this release supports (1, 2 or 3), then copies to the new destination. It refuses an existing target and any WAL or SHM companion files. Do not delete a database to satisfy that guard. Move it aside instead.

On the VM the hourly timer keeps the newest 72 `hourly-*.db` files and their manifests. It never removes `pre-*` backups or any other file in the directory. The `pre-<release>` backup taken before an upgrade is how a rollback restores the earlier database. Backups contain session records and signing material, so protect them like the database and keep them out of Git. Restoring from a backup file can leave `-wal` and `-shm` files beside it, which the hourly job does not prune.

A restored database is the service as it was when the backup was taken. Before you run one as the live database:

- Run `auth -- revoke <username>` for each account. A session that was valid at backup time is valid again until it expires, including one you revoked since.
- Check `auth -- list`. An account disabled after the backup is enabled again, and a password changed after it is the old one.
- Deal with the outbox if Telegram is configured. Alerts that were waiting at backup time are sent again if they are less than 24 hours old. [DEPLOYMENT.md](DEPLOYMENT.md#telegram-alerts) has the command that discards them.

## Upgrading

The current schema is 3. Opening an older database migrates it forward in one transaction, and the migration is idempotent and tested from v1 and v2 databases. Opening a database newer than the running code is refused with a message to restore a pre-upgrade backup. Version 3 adds heartbeat credentials and signals, the notification outbox, users and sessions. It leaves existing rows byte-identical. Legacy v1 observations keep their content with ambiguous provenance, and old unexecuted proposals are invalidated. `GET /api/health` reports the applied `schema`.

Freshness can run out before an approval token does. Refresh the evidence and replace the proposal. An acknowledgement never suppresses future checks. A new target revision gets its own immediate schedule, and a delayed worker from the old revision cannot overwrite it.

## Pausing and resuming the Azure VM

The commands are in the [README](../README.md#on-demand-azure-operation). This is the checklist around them.

To pause:

1. Run `sentinel-vm health`. Note any open incident, and any notification waiting to send: it will go out after the restart if that happens within 24 hours.
2. If a heartbeat monitor's deadline will pass while the VM is off and you do not want an alert for it, pause that monitor in the dashboard. Leave the ones you do want to hear about.
3. Run `sentinel-vm stop`. It runs a backup on the VM, deallocates it and confirms that Azure reports it deallocated. If the backup fails it leaves the VM running and says so.

To resume:

1. Run `sentinel-vm start`, wait about a minute, then run `sentinel-vm health`.
2. Run `sentinel-vm connect` and open the dashboard. Sessions end after two hours without use, so you may have to sign in again.
3. Resume any monitors you paused. A resumed heartbeat monitor gets a fresh deadline from that moment.

What to expect:

- The time the VM was off has no observations and no check runs. Sentinel records what it saw and nothing else.
- A heartbeat monitor whose deadline passed during the pause opens an incident on boot and alerts. That is a real missed signal. If you monitor the hourly backup this way and the pause was longer than its interval plus grace, expect an ALERT for it, then a RECOVERED message once the catch-up backup reports.
- A proposal assembled before the pause is refused if its evidence is now too old. Assemble a new one.
- Azure can refuse to start a deallocated VM when its size has no capacity at that moment. Nothing is lost. Try again later, and do not leave starting it until just before you need it.
- If SSH times out while `sentinel-vm status` says running, your public address has probably changed. Point the SSH rule at the new one: `az network nsg rule update -g <group> --nsg-name <nsg> -n <rule> --source-address-prefixes <your-ip>/32`.

## Disk and memory

There are no runtime npm packages, model downloads or media. The development dependency tree is about 41 MB. The service has a 512 MB memory cap under systemd. Check free disk before builds on a small laptop. Do not clean caches you did not create.

## Continuous integration

`.github/workflows/checks.yml` builds, runs the backend tests and the evaluation, installs Chromium on its own runner and runs both browser journeys. The latest hosted result for any revision is in Actions. [VERIFICATION.md](VERIFICATION.md) records the revision-specific results.

## Source export

`python3 scripts/release.py --archive` requires a clean tree, scans reachable local history, exports tracked HEAD only and verifies each ZIP entry against its Git blob. Archives and manifests are ignored by Git. The earlier review ZIP that was reported to include `.git`, dependencies, SQLite/WAL and signing material must not be published, and this pass does not reuse or certify it.
