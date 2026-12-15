# Sentinel

Sentinel is a small monitoring and incident-response workspace. It checks HTTP endpoints and TLS certificates, listens for heartbeats from scheduled jobs, opens an incident when something stops working, and lets a person approve one narrow, evidence-checked response. It keeps its state in one SQLite file on one machine and can run on a laptop or on a small Linux VM.

It is deterministic. There is no language model in it, no automatic remediation and no way to run a shell command. The worst thing an approval can do is acknowledge an incident, and an acknowledgement does not fix anything.

![Sentinel Overview from a real run: two HTTP checks and a TLS check against public hosts, plus a demo job that reports by heartbeat](evidence/real-overview.png)

The screenshot is a real run on a laptop. It uses the real clock, real requests to `example.org` and `www.iana.org`, and a demo job reporting by heartbeat. The red cell on the demo job's row is a heartbeat I stopped on purpose to watch Sentinel notice. A synthetic sample workspace is also built in. It is labeled as fictional everywhere it appears and never contacts anything.

## Where this stands

| Area | State |
|---|---|
| Incident workspace, approvals, kill switch, audit | Working and tested. |
| Overview, monitor management in the UI, heartbeats | Working and tested, including a real missed heartbeat that opened and closed an incident. |
| Real sign-in (cloud mode) | Working and tested. |
| systemd unit, installer, rollback, hourly backup | Written and rehearsed in a scratch directory. Unit files pass `systemd-analyze verify`. Not yet run on a VM. |
| Azure deployment | Not done. The CLI session could not see a subscription, so nothing was created. [Deployment guide](docs/DEPLOYMENT.md). |
| Telegram alerts | Implemented and tested against a recording transport. No real message has been sent yet, because no bot token was supplied. |
| Phone receipt of an alert, laptop-off run | Not verified. Only the owner can confirm these. |

## One example from start to finish

Suppose a nightly job backs up a database. You create a heartbeat monitor for it, expecting a signal every hour with 15 minutes of grace. The job's last step, after it has checked its own output, is one authenticated request to Sentinel.

```mermaid
sequenceDiagram
  participant J as Backup job
  participant S as Sentinel
  participant T as Telegram
  participant O as Operator
  loop every hour
    J->>S: POST /hb/id with a bearer token
  end
  Note over J: The job hangs and sends nothing
  Note over S: Deadline passes: last signal + 1 h + 15 min
  S->>S: Record an overdue observation and open an incident
  S->>T: Alert from the outbox, retried until accepted or expired
  O->>S: Open the incident and review the evidence
  O->>S: Approve the proposed acknowledgement
  Note over S: Acknowledged. Nothing was repaired.
  J->>S: A valid heartbeat arrives
  S->>S: Resolve the incident
```

Sentinel did not restart the job and it could not have. The incident says that a signal did not arrive, which is evidence of silence and not a diagnosis. The operator saw the last healthy time, the missing deadline and what is unknown, then approved a response that is limited to marking the incident acknowledged. The approval worked once, expired after five minutes and was tied to that evidence and that session. The incident closed only when the job sent a valid signal.

An HTTP or TLS check follows the same path with a different trigger. A scheduler requests a public URL or reads its certificate, records an observation, and two failing results in a row open an incident. Two healthy results close it. A TLS check warns 14 days before expiry and reports an untrusted certificate separately from an expiring one. A check Sentinel could not complete is recorded as unknown, a state of its own that never counts as healthy.

## The terms, briefly

A monitor is something Sentinel watches: an HTTP check, a TLS check or a heartbeat. An observation is one recorded result for a monitor. A target revision is one version of a monitor's target or schedule. Changing either starts a new revision so old results are never mixed into new figures. An incident episode is one period of failure and the evidence that belongs to it. A proposal is a response the deterministic engine suggests from an episode's evidence, with exact arguments. The evidence snapshot is the frozen copy of what the reviewer saw. An approval is a single-use token bound to that proposal, that snapshot and the approving session. A notification is a message in the outbox waiting to be delivered.

## How the pieces fit

```mermaid
flowchart LR
  you["You, in a browser"] -- "SSH tunnel" --> dash["Dashboard and API<br/>127.0.0.1:4317"]
  jobs["Your jobs and cron"] -- "POST /hb/id with token" --> ingress["Heartbeat ingress<br/>127.0.0.1:4318"]
  subgraph proc ["One Sentinel process, systemd, user sentinel"]
    dash --> core["Lifecycle, approvals, audit"]
    ingress --> core
    sched["Scheduler"] --> core
    core --> db[("SQLite, WAL")]
    outbox["Notification outbox"] --> core
  end
  sched -- "pinned public DNS, no redirects" --> targets["Public HTTP and TLS targets"]
  outbox -- "HTTPS" --> tg["Telegram Bot API"]
  timer["systemd timer, hourly"] --> backup["Online backup"]
  db -.-> backup
  backup --> files[("Backups, newest 72 kept")]
```

Control flows in one direction. A monitor definition feeds the scheduler or the heartbeat ingress. Either one produces an observation. Observations group into an incident episode. In the same transaction that opens or closes the episode, a row goes into the notification outbox. The engine proposes a response from the episode's evidence, a human approves it, a bounded action runs in a transaction that also consumes the approval, and the audit log records everything. The dashboard and the heartbeat ingress are separate listeners, so exposing the ingress later would not expose the dashboard.

## Try it in two minutes

Needs Node 22.23.2 (see `.nvmrc`; the bundled SQLite is 3.51.3). There are no runtime dependencies.

```bash
cd sentinel
nvm use
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm start
```

Open http://127.0.0.1:4317 and choose an operator or read-only session. A fresh `data/sentinel.db` is filled with four synthetic monitors. Sample mode makes no outbound requests and needs no credentials. The role picker in this mode is a demonstration facility and proves nothing about identity, so keep it on loopback.

## Run it for real

Cloud mode has no sample data and no role picker. It needs a real account, an absolute database path and a loopback or private-network bind. The server refuses to start otherwise.

```bash
export SENTINEL_MODE=cloud SENTINEL_DB="$PWD/data/live.db" SENTINEL_HEARTBEAT_PORT=4318
npm run auth -- create alice operator      # hidden password prompt; the password never goes in argv
npm start
```

Sign in at http://127.0.0.1:4317, open Monitors and add a check. Only public targets are accepted: Sentinel refuses private and loopback addresses when a monitor is saved and again before every probe. Monitors can also come from a file (`SENTINEL_CONFIG=./config/local.json`, see `config/example.json`). A file monitor belongs to the file until you take it over in the UI. After that, a file entry with the same id is skipped and noted in the audit log.

A heartbeat monitor shows its token once and stores only a SHA-256 digest. Keep the token in a file only you can read and send the signal from the job. The header goes to curl on stdin so the token never appears in a process's arguments:

```bash
printf 'header = "Authorization: Bearer %s"\n' "$(cat "$SENTINEL_HB_TOKEN_FILE")" | \
  curl -fsS -m 10 -X POST -K - "$SENTINEL_URL/hb/$SENTINEL_HB_ID"   # SENTINEL_URL is http://127.0.0.1:4318 on the same machine
```

The deadline is the last signal plus the interval plus the grace period, and a monitor is overdue only after it. The next valid signal resolves the incident. A paused monitor answers 409, an unknown monitor and a wrong token answer an identical 401, and a rotated token stops working at once. Senders for curl, Python and Node, a cron line, a systemd timer and a demo job are in [examples/heartbeat](examples/heartbeat/README.md).

## Backups

On the VM a systemd timer starts `deploy/backup-run.sh` every hour. It takes an online backup through the SQLite backup API, which is consistent where a plain `cp` of a WAL database may not be. It writes `hourly-<UTC time>.db` and a checksum manifest to `/var/backups/sentinel`, keeps the newest 72, and never touches other files in that directory, including the `pre-*` backups taken before each upgrade. Only after the backup exists does it send a heartbeat to Sentinel, so the job above is Sentinel watching its own backups.

```bash
npm run restore -- /var/backups/sentinel/hourly-<stamp>.db /var/lib/sentinel/restored.db
```

Restore verifies the checksum, SQLite's integrity check and the schema, and refuses an existing target or leftover WAL files. It never overwrites anything. Tests run the backup script against a real server and check that a failed backup sends no heartbeat.

## Deploying and reaching it

The plan is one small Linux VM under systemd, with a dedicated non-root user, settings in `/etc/sentinel`, secrets in separate 0400 files, the database on durable disk and the dashboard on loopback only. You reach it through `ssh -N -L 4317:127.0.0.1:4317 <user>@<vm-address>`. The firewall allows SSH from the owner's address and nothing else. Nothing is public, and the heartbeat ingress serves only `POST /hb/<id>`. [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) has the commands. `deploy/install.sh` and `deploy/rollback.sh` print their plan unless given `--apply`, never delete a release, database or backup, and were exercised in a scratch directory including a rollback that restores the pre-deploy database. Nothing has been created in Azure, so what the subscription's credit is and what any older VM costs are both unverified.

## Why it is built this way

It is deterministic because the approval step is the point of the project, and a system whose behavior can be tested exactly is easier to trust than one that cannot. The engine only assembles evidence and proposes. A reviewer sees the exact action and arguments.

It uses SQLite on one machine because the workload is a few dozen monitors, and a single writer with short transactions keeps every state change easy to reason about. The cost is a single failure domain. If the VM goes down, Sentinel goes with it, and nothing watches the watcher.

Approvals are bound to evidence because a token that only says "yes" can be replayed on a different incident or used after the situation changed. Here the token is an HMAC over the action, its arguments, the evidence digest and the approving session. It is consumed in the same transaction as the action, and the kill switch and evidence freshness are checked inside that transaction.

There are no automatic shell actions because the cost of a wrong command on a real machine is far higher than the cost of a person reading a screen. The only effects are database updates, committed together with the audit entry.

Alerts go through an outbox because an alert must never be lost to a crash or sent for a change that rolled back. Delivery is therefore at least once. A rare duplicate is accepted over a silent gap. Egress is checked at save time and again at probe time, with every DNS answer validated and the connection pinned to the checked address, because a target that was fine yesterday can resolve somewhere private today. Leases and target revisions stop a slow worker from overwriting a newer schedule. None of this makes the service production-ready, audited or highly available, and the limits below say where it falls short.

## Verify

```bash
npm test               # builds, then runs the backend suite
npm run evaluate       # deterministic scenarios
SENTINEL_BROWSER=/usr/bin/google-chrome npm run browser
```

On the last full local run of this tree: 150 backend tests, 24 of 24 evaluation scenarios, and 126 browser assertions (67 for the original journey and the sample Overview, 59 for the live-monitoring journey). Those are synthetic checks with scripted probes and an injected clock. They show that state transitions and refusals behave as designed. They say nothing about real-world uptime or accuracy. The separate real run, with the real clock and real public targets, is what the screenshots come from, and it lasted minutes. The [verification ledger](docs/VERIFICATION.md) lists each gate with its revision, evidence and what was not verified. The GitHub Actions workflow runs the same build, tests, evaluation and browser journeys on every push.

## Known limits

One machine and one disk. A VM outage is a Sentinel outage and nothing independent notices. Notification delivery is at least once and cannot be exactly once. A heartbeat shows that a signal arrived, not that the job did useful work, and a missing one shows silence, not cause. HTTP checks read only the status line. There is one notification channel. Sign-in has no second factor. No independent security review has been done. [All limits](docs/LIMITATIONS.md).

## Repository map

`src/` is the server: `store.ts` and `migrations.ts` (SQLite, schema 3), `lifecycle.ts` (incident rules), `scheduler.ts`, `monitors.ts` and `network.ts` (checks and egress), `heartbeat.ts`, `notify.ts`, `auth.ts`, `policy.ts` and `agent.ts` (approvals and proposals), `overview.ts`, `server.ts` and `main.ts`. `web/` is the vanilla TypeScript UI. `deploy/` holds the unit files and the install, rollback, backup and packaging scripts. `examples/heartbeat/` has the senders. `scripts/` has the backup, restore and account tools and the browser journeys. `test/` is the backend suite and `evidence/` holds screenshots and machine-readable results.

## A quick demo

A three-minute version, without the backup job: start cloud mode as above, add a heartbeat monitor with a one-minute interval and 30 seconds of grace, start `examples/heartbeat/demo-job.sh 30`, and watch the Overview show it healthy. Stop the job with Ctrl-C. About 90 seconds after its last signal an incident opens. Review it, approve the acknowledgement, restart the job, and the incident closes on the next signal while the 24 hour strip keeps the failure. [docs/DEMO.md](docs/DEMO.md) has the full script and the expected state at each step.

## Read more

[Architecture](docs/ARCHITECTURE.md) · [Operations](docs/OPERATIONS.md) · [Deployment](docs/DEPLOYMENT.md) · [Security](docs/SECURITY.md) · [Known limits](docs/LIMITATIONS.md) · [Verification ledger](docs/VERIFICATION.md) · [Evidence policy](docs/EVIDENCE-POLICY.md) · [Evaluation](docs/EVALUATION.md) · [Demo script](docs/DEMO.md) · [Design rationale](DESIGN.md) · [Source extraction and attribution](docs/ATTRIBUTION.md) · [Research](docs/RESEARCH.md)

The private repository is [afnanadil2007-design/sentinel](https://github.com/afnanadil2007-design/sentinel).
