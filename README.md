# Sentinel

Sentinel is a self-hosted monitoring and incident-response service for a handful of websites and scheduled jobs. It checks HTTP endpoints and TLS certificates, listens for heartbeats from cron jobs, opens an incident when something stops working, sends the alert to Telegram and lets a person approve one narrow, evidence-checked response.

It is one Node.js process and one SQLite file, with no runtime dependencies. It runs on a laptop or on a small Linux VM. There is no language model in it, no automatic remediation and no way for it to run a shell command.

![Sentinel's Overview from a real run: two HTTP checks, a TLS check and a job that reports by heartbeat](evidence/real-overview.png)

**Contents:** [The problem](#the-problem) · [What it does](#what-it-does) · [Three ways to run it](#three-ways-to-run-it) · [Architecture](#architecture) · [Incident lifecycle](#monitoring-scheduling-and-the-incident-lifecycle) · [Approval and security](#human-approval-and-security) · [Telegram](#telegram-alerts) · [Run it locally](#run-it-locally) · [Monitor something real](#monitor-something-real) · [Deploy to Azure](#deploy-to-azure) · [On-demand Azure operation](#on-demand-azure-operation) · [Backups](#backup-and-recovery) · [Testing](#testing-and-evaluation) · [Trade-offs](#engineering-decisions-and-trade-offs) · [Limitations](#known-limitations) · [Screenshots and demo](#screenshots-and-demo)

## The problem

The failures that hurt a small project are usually quiet. A certificate expires. A nightly backup job stops running, and nobody finds out until the backup is needed. Noticing is the first half of the problem, and it is well understood: poll the things that answer, and set a deadline for the things that report in.

The second half is what Sentinel was built to explore. Once software can propose a response to an incident, what has to be true before that response is allowed to run? Sentinel's answer is that a person approves it, the approval is bound to the exact action and the evidence that person saw, it works once, and all of that is checked again at the moment of execution.

## Who it is for

It suits a developer or a small team with a few public endpoints or scheduled jobs who wants to own the whole thing and be able to read it. Typical uses:

- Know when a public site or API stops returning a 2xx response.
- Know before a TLS certificate expires, and separately when it is untrusted.
- Know when a cron job, backup or data sync has not reported success by its deadline.
- Keep a record of what was observed, who approved what and when.

It is the wrong tool if you need high availability, checks from several regions or an on-call rotation with escalation.

## What it does

- HTTP and TLS checks against public targets, on a durable schedule.
- Heartbeat monitors with a per-monitor token, an expected interval and a grace period.
- Incidents with their evidence attached. A check that could not be completed is recorded as unknown, which never counts as healthy.
- One approval-gated response, with single-use approvals, a kill switch and an audit log.
- Telegram alerts for opened and recovered incidents, through a transactional outbox.
- Accounts with operator and viewer roles, and server-side sessions.
- Hourly online backups, verified restore, and an installer with rollback for systemd.
- Scripts to pause an Azure deployment between uses and resume it later.

## Three ways to run it

| | On your laptop | On Azure, always on | On Azure, on demand |
|---|---|---|---|
| What runs | `npm start` | A systemd service on a small VM | The same VM, deallocated when you are not using it |
| Checks and alerts | While the process runs | Continuously | Only while the VM is running |
| Where state lives | A SQLite file in the checkout or a path you choose | The VM's disk | The VM's disk, unchanged by pausing |
| To come back after a break | `npm start` | Nothing to do | Start the VM. No reinstall and no reconfiguration |
| What Azure bills | Nothing | VM, disk, public IP | Disk and static public IP while paused, plus the VM while it runs |
| Good for | Development and the sample workspace | Monitoring that matters | Demos and occasional use |

## Architecture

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

| Layer | Choice |
|---|---|
| Language and runtime | TypeScript on Node.js 22.23.2, using Node's built-in `http`, `tls`, `crypto` and `sqlite` |
| Storage | SQLite 3.51 in WAL mode, `synchronous=FULL`, versioned migrations |
| Frontend | TypeScript and CSS with no framework, served by the same process |
| Passwords and approvals | scrypt for passwords, HMAC-SHA256 for approval tokens |
| Operations | systemd service and timer, shell scripts for install, rollback, backup and Azure power control |
| Tests | Node's test runner, a deterministic scenario evaluator, Playwright browser journeys, GitHub Actions |

The code is split by responsibility:

| Path | Contents |
|---|---|
| `src/store.ts`, `src/migrations.ts` | Persistence, transactions, schema |
| `src/scheduler.ts`, `src/monitors.ts`, `src/network.ts` | Due checks, leases, egress policy, HTTP and TLS probes |
| `src/heartbeat.ts` | Heartbeat tokens, ingestion and deadlines |
| `src/lifecycle.ts` | When an incident opens and when it closes |
| `src/agent.ts`, `src/policy.ts`, `src/evidence.ts` | Proposals, evidence snapshots, approval and execution |
| `src/notify.ts` | Outbox and the Telegram transport |
| `src/auth.ts`, `src/server.ts` | Accounts, sessions, HTTP API |
| `web/` | Dashboard |
| `deploy/`, `scripts/`, `examples/heartbeat/` | Operations, account and backup tools, heartbeat senders |

## Monitoring, scheduling and the incident lifecycle

A monitor is something Sentinel watches. Each check or heartbeat produces an observation, and observations open and close incidents.

- **HTTP and TLS** checks open an incident after two failing results in a row and close it after two healthy ones. Before every probe the target's DNS answers are checked and the connection is pinned to them.
- **Heartbeats** have a deadline: the last accepted signal plus the interval plus the grace period. One missed deadline opens an incident and one valid signal closes it.
- **Scheduling is durable.** Each monitor's next due time is a row in SQLite, and a worker takes a 30-second lease before running it. If the process dies mid-check, the lease expires and the check runs again after restart.
- **Edits start a new revision.** Changing a target or a heartbeat schedule starts a new target revision, so results from the old definition never count toward the new one.

A heartbeat incident from start to finish:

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
  S->>T: ALERT, from the outbox
  O->>S: Open the incident and review the evidence
  O->>S: Approve the proposed acknowledgement
  Note over S: Acknowledged. Nothing was repaired.
  J->>S: A valid heartbeat arrives
  S->>S: Resolve the incident
  S->>T: RECOVERED
```

Sentinel did not restart the job and could not have. The incident says that a signal did not arrive, which is evidence of silence and not a diagnosis.

## Human approval and security

The engine that suggests a response is deterministic. It can read an incident's evidence and propose acknowledging the incident, and that is all. To run the proposal:

1. The engine freezes the observations it used into a snapshot and hashes the action, its arguments and that snapshot.
2. An operator reviews the exact action, arguments and evidence, and approves. The server issues a token signed with HMAC-SHA256 over that hash, valid for at most five minutes and tied to the operator.
3. Execution happens in one transaction that re-checks the kill switch, the incident's state, the target revision, the evidence freshness and the signature, consumes the token and writes the audit entry. If any check fails, nothing happens and the refusal is audited.

The other boundaries:

- The dashboard binds to loopback. On a VM it is reached through an SSH tunnel, and the server refuses to start on a wildcard or public address.
- Passwords are stored as scrypt hashes. Sessions are server-side, `HttpOnly`, `SameSite=Strict`, with idle and absolute expiry.
- Heartbeat tokens are shown once and stored as SHA-256 digests. A token can report for one monitor and do nothing else.
- Probes refuse private, loopback, link-local and reserved addresses, and do not follow redirects.
- The Telegram token and chat id are read from files only the service user can read. They are never in the environment, the database or the logs.

[docs/SECURITY.md](docs/SECURITY.md) has the threat model. No independent security review has been done.

## Telegram alerts

When an incident opens or recovers, the notification is inserted into an outbox table in the same transaction as the state change, so an alert cannot be sent for a change that rolled back or lost to a crash. A dispatcher delivers due rows, retries temporary failures with exponential backoff up to eight attempts, honours Telegram's `retry_after` and expires anything older than 24 hours. Delivery is at least once.

Setup is a bot token, your chat id and two lines in the service's settings file. [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#telegram-alerts) has the steps, including what to do if incidents were recorded before the bot existed.

## Run it locally

You need Node 22.23.2 (see `.nvmrc`). This starts the sample workspace, which uses synthetic data, makes no outbound requests and needs no accounts or credentials.

```bash
git clone https://github.com/afnanadil2007-design/sentinel.git
cd sentinel
nvm use
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm start
```

Open http://127.0.0.1:4317 and choose an operator or read-only session. Ctrl-C stops it. The role picker exists only in this mode and proves nothing about identity, so keep it on loopback.

## Monitor something real

Cloud mode has no sample data and no role picker. The name refers to how it behaves; you can run it on your laptop.

```bash
export SENTINEL_MODE=cloud SENTINEL_DB="$PWD/data/live.db" SENTINEL_HEARTBEAT_PORT=4318
npm run auth -- create alice operator      # asks for a password at a hidden prompt
npm start
```

Sign in at http://127.0.0.1:4317, open Monitors and add an HTTP, TLS or heartbeat monitor. Monitors can also come from a file (`SENTINEL_CONFIG`, see `config/example.json`).

A heartbeat monitor shows its token once. Put it in a file only you can read and make this the last step of the job, after the job has checked its own work:

```bash
printf 'header = "Authorization: Bearer %s"\n' "$(cat "$SENTINEL_HB_TOKEN_FILE")" | \
  curl -fsS -m 10 -X POST -K - "$SENTINEL_URL/hb/$SENTINEL_HB_ID"   # SENTINEL_URL is http://127.0.0.1:4318 on the same machine
```

The header goes to curl on stdin, so the token never appears in a process's arguments. Senders for Python and Node, a cron line and a systemd timer are in [examples/heartbeat](examples/heartbeat/README.md). All settings are in [docs/OPERATIONS.md](docs/OPERATIONS.md#settings).

## Deploy to Azure

The deployment is deliberately small:

- One Ubuntu 24.04 VM in a burstable size, with a managed disk and a static public IP.
- A network security group with one inbound rule: SSH, from your address only. Ports 4317 and 4318 stay closed.
- Sentinel as a hardened systemd service under its own non-root user, with releases in `/opt/sentinel`, settings and secrets in `/etc/sentinel` and data in `/var/lib/sentinel`.
- A systemd timer for hourly backups.

[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) has every command: creating the VM, pinning its host key, building a release, installing, upgrading and rolling back. Nothing in it is specific to Azure except creating the VM and the firewall rule.

## On-demand Azure operation

A deployed Sentinel does not have to run all the time. Deallocating the VM releases its compute, and starting it again brings Sentinel back as it was. The operating system, Node, the installed release, the systemd units, the settings and the database are all on the VM's disk, so nothing is reinstalled or reconfigured.

### Commands

`deploy/azure.sh` wraps the five things you need. It uses your existing `az` login and SSH setup, and reads the names of your subscription, resource group and VM from a file outside the repository:

```bash
mkdir -p ~/.config/sentinel
cp deploy/azure.env.example ~/.config/sentinel/azure.env    # then edit it
install -m 0755 deploy/azure.sh ~/.local/bin/sentinel-vm    # optional: a command that works without the checkout
```

| You want to | Command | Without the script |
|---|---|---|
| See whether it is on | `sentinel-vm status` | `az vm get-instance-view -g <group> -n <vm> --query "instanceView.statuses[1].displayStatus" -o tsv` |
| Turn it on | `sentinel-vm start` | `az vm start -g <group> -n <vm>` |
| Check that Sentinel is working | `sentinel-vm health` | `ssh <vm> 'systemctl is-active sentinel sentinel-backup.timer; curl -fsS http://127.0.0.1:4317/api/health'` |
| Open the dashboard | `sentinel-vm connect` | `ssh -N -L 4317:127.0.0.1:4317 <vm>`, then open http://127.0.0.1:4317 |
| Turn it off | `sentinel-vm stop` | `ssh <vm> sudo systemctl start sentinel-backup.service`, then `az vm deallocate -g <group> -n <vm>` |

The script checks that the subscription and the VM's resource id are exactly the configured ones before it changes anything. `start` and `stop` can be repeated safely, `stop` takes a backup first, and no command creates or deletes a resource. Exit codes are listed at the top of the script.

Use `deallocate`, not `stop`, if you call `az` yourself. A VM that is stopped but not deallocated is still billed for compute.

### What pausing keeps and what it turns off

| Kept | Not available until you start the VM again |
|---|---|
| Monitors, incidents, observations and the audit log | Scheduled HTTP and TLS checks |
| Accounts and their passwords | Heartbeat ingestion. Jobs that report to it get no answer |
| Telegram configuration and the outbox | Telegram alerts |
| The installed release and its settings | The dashboard |
| Backups already taken | New backups |

Deallocation stops compute charges. It does not stop charges for the managed disk or a static public IP, and nothing here shuts the VM down on a timer or caps what Azure bills.

### What happens when it comes back

- systemd starts Sentinel and the backup timer on boot. A backup that came due while the VM was off runs shortly after boot.
- HTTP and TLS checks that are overdue run within seconds. The time the VM was off has no observations. Sentinel does not fill it in.
- A heartbeat monitor whose deadline passed during the pause is genuinely overdue, so an incident opens and an alert is sent. It closes when the job next reports. If you do not want that for a planned pause, pause those monitors in the dashboard first and resume them afterwards.
- A response that was waiting for approval has to be assembled again if its evidence has aged past the freshness limit.
- An alert queued before the pause is delivered after it, unless it is more than 24 hours old.

This was tested on the deployed VM. Deallocating took 44 seconds. After 18 minutes off, Sentinel was answering 55 seconds after `sentinel-vm start`, ran the backup it had missed and alerted on a job whose deadline had passed in the meantime. [The results](docs/VERIFICATION.md#final-acceptance-16-december-2026).

[docs/OPERATIONS.md](docs/OPERATIONS.md#pausing-and-resuming-the-azure-vm) has the checklist for a planned pause.

## Backup and recovery

On the VM a systemd timer runs `deploy/backup-run.sh` every hour. It takes an online backup through the SQLite backup API, which is consistent where a plain `cp` of a WAL database may not be, writes a checksum manifest beside it and keeps the newest 72. It can report its own success to a heartbeat monitor, so a backup that stops happening raises an incident.

```bash
npm run restore -- /var/backups/sentinel/hourly-<stamp>.db /var/lib/sentinel/restored.db
```

Restore verifies the checksum, SQLite's integrity check and the schema, and only ever writes to a path that does not exist yet. [docs/OPERATIONS.md](docs/OPERATIONS.md#backups-and-restore) covers putting a restored database into service. A backup on the same disk does not survive the disk, so copy one elsewhere now and then.

## Testing and evaluation

```bash
npm test               # builds, then runs the backend and script tests
npm run evaluate       # 24 deterministic scenarios: detection, tool limits, actions, verification
SENTINEL_BROWSER=/usr/bin/google-chrome npm run browser   # 126 browser assertions
```

GitHub Actions runs all three on every push. The tests use scripted probes and an injected clock, so they establish that state transitions and refusals behave as designed. They do not measure uptime or detection accuracy in the field.

[docs/VERIFICATION.md](docs/VERIFICATION.md) records what was checked on a real VM on 16 December 2026: deployment and upgrade, a killed process, a reboot, a deallocation and restart, a restore of a backup made by the timer, and a missed heartbeat that sent a Telegram alert and then a recovery message. It also records a 20 December run where both messages reached the phone with the laptop shut down, and a 23 December walkthrough in which the owner stopped a job's heartbeat, got the alert on a phone, approved the acknowledgement by hand, restored the heartbeat and got the recovery message. It says what has not been checked too.

## Engineering decisions and trade-offs

**Deterministic proposals instead of a model.** The approval boundary is the interesting part of the project, and it can only be tested exactly if the thing on the other side of it behaves the same way every time. The cost is that Sentinel cannot diagnose anything. It says what it observed.

**SQLite on one machine instead of a database server.** A few dozen monitors need very little, and a single writer with short transactions makes it straightforward to commit an incident, its evidence and its alert together. The cost is a single failure domain: if the VM is down, nothing is watching, including nothing watching the VM.

**An SSH tunnel instead of a public dashboard.** It removes TLS certificates, a reverse proxy and an internet-facing login page from the problem. The cost is that you need SSH access from an allowed address, and jobs on other hosts cannot send heartbeats without more setup.

**At-least-once delivery instead of at-most-once.** If a send times out, Sentinel cannot know whether Telegram got it. It retries, so a rare duplicate is possible. For an alert, a duplicate is the better failure.

**Unknown as its own state.** Treating "the check could not run" as healthy hides outages, and treating it as failing pages people for DNS hiccups. Keeping it separate costs a third state in every view and every rule.

**Defects that only deployment found.** Three bugs passed the local test suite and appeared on the first real VM: command-line tools did nothing when run through the release symlink, a setting in the monitor file was silently ignored, and Node's 250 ms per-address connect timeout broke alerts and checks against hosts farther away than that. Each has a regression test now.

## Known limitations

- One machine, one disk, one region. A VM outage is a Sentinel outage.
- While an Azure deployment is deallocated, nothing is monitored and nothing is sent.
- HTTP checks read the status line only. A 200 with the wrong content looks healthy.
- A heartbeat proves a signal arrived, not that the job did useful work.
- Telegram is the only alert channel, with no escalation if nobody reads it.
- Sign-in has no second factor.
- While the dashboard waits for a response it ignores other clicks. Over a slow tunnel a click may need repeating.
- It has run on one VM for about a week, not months, and nobody has measured its uptime. There has been no load test and no independent security review.

The full list is in [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Screenshots and demo

| | |
|---|---|
| ![An open incident with the evidence that opened it](evidence/real-incident.png) | ![The review dialog: exact action, arguments and evidence, before approval](evidence/approval-review.png) |
| An incident and its evidence | What the operator sees before approving |
| ![The same monitor after the job reported again, with the failure kept in its history](evidence/real-recovered.png) | ![A heartbeat monitor's detail page with its schedule and recent signals](evidence/real-detail.png) |
| Recovery, with the failure kept in history | A heartbeat monitor |

[Watch the walkthrough on Google Drive](https://drive.google.com/file/d/169nk83FbcUkHOUk_Lamr_ag9fDF-q5z7/view) (about 6 minutes), or follow [docs/DEMO.md](docs/DEMO.md) as a ten-minute tour if you want to run it yourself. There is also a [Sentinel case study](https://afnanadil.framer.website/work/sentinel) in [my portfolio](https://afnanadil.framer.website/).

## Further reading

[Architecture](docs/ARCHITECTURE.md) · [Operations](docs/OPERATIONS.md) · [Deployment](docs/DEPLOYMENT.md) · [Security](docs/SECURITY.md) · [Known limits](docs/LIMITATIONS.md) · [Verification ledger](docs/VERIFICATION.md) · [Evidence policy](docs/EVIDENCE-POLICY.md) · [Evaluation](docs/EVALUATION.md) · [Demo script](docs/DEMO.md) · [Design rationale](DESIGN.md) · [Attribution](docs/ATTRIBUTION.md) · [Research](docs/RESEARCH.md)

## Licence

Sentinel is released under the [MIT License](LICENSE). The bundled IBM Plex fonts keep their own licence, the [SIL Open Font License 1.1](web/fonts/OFL.txt). [Attribution](docs/ATTRIBUTION.md) lists everything that was reused.
