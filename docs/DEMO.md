# Demo script

One recording, in two parts. Part 1 takes two to three minutes and shows one real flow: a job reports by heartbeat, goes quiet, Sentinel opens an incident, a person reviews the evidence and approves one bounded response, and the job comes back. Part 2 is an optional technical deep dive of three or four more minutes. Nothing here is faked. The clock, the checks and the heartbeats are real.

## Set up (off camera)

Use a fresh, disposable database so no old data appears, and never your real one. Run from the repository on Node 22.23.2.

```bash
nvm use && npm ci --ignore-scripts --no-audit --no-fund && npm run build
export SENTINEL_MODE=cloud SENTINEL_HEARTBEAT_PORT=4318
export SENTINEL_DB="$HOME/.local/share/sentinel-demo/sentinel.db"
mkdir -p "$(dirname "$SENTINEL_DB")"
npm run auth -- create demo operator          # hidden password prompt
npm run auth -- create viewer viewer            # optional, for the read-only part of the deep dive
npm start
```

Open http://127.0.0.1:4317 in a clean 1440 pixel browser window, sign in as `demo`, and add these monitors before recording so their first checks have run:

| Name | Kind | Target | Schedule |
|---|---|---|---|
| Public example site | HTTP | `https://example.org/` | every minute |
| IANA certificate | TLS | `www.iana.org` | every 5 minutes |
| Demo job | Heartbeat | none | expect a signal every minute, 30 seconds of grace |

The heartbeat monitor shows its token once. Put it in a file only you can read, then start the sender in a second terminal:

```bash
umask 077 && mkdir -p ~/.config/sentinel && cat > ~/.config/sentinel/hb-token     # paste, Enter, Ctrl-D
SENTINEL_URL=http://127.0.0.1:4318 SENTINEL_HB_ID=<monitor id> \
  SENTINEL_HB_TOKEN_FILE=$HOME/.config/sentinel/hb-token examples/heartbeat/demo-job.sh 30
```

Keep the token off screen, close other projects and notifications, and do not show the password. Telegram is not configured in this demo, and the Notifications page says so. Do not describe it as working until a real message has reached your phone.

## Part 1: the two to three minute version

1. Overview (30 seconds). "Sentinel watches websites, certificates and scheduled jobs. A person approves one narrow response. There is no AI model and it cannot run commands. Everything here is a recorded check or heartbeat." Point at the banner and the three healthy rows. Point at the heartbeat row's latency: "Not measured. Sentinel does not invent a number."
2. The sender (20 seconds). Show the terminal printing "run N: ok, heartbeat sent" and the Demo job page's last signal moving. "The job does a small piece of work, checks it, and only then reports."
3. Stop it (45 seconds). Press Ctrl-C in the sender's terminal. "Sentinel cannot know the job died. It only knows a signal did not arrive." Talk over the wait: one process, one SQLite file, dashboard on loopback behind an SSH tunnel. The incident opens about 90 seconds after the last signal, so cut the wait when editing. Open Incidents and read the sentence "A missing signal is evidence that it did not arrive, not proof that the job failed."
4. Review and approve (45 seconds). Choose Assemble response, then Review response. Show the exact action, its arguments, the frozen evidence and what is unknown. "This approval works once, expires in five minutes, is bound to this evidence and my session, and is refused if the evidence is stale." Approve. Open Audit history to show one approval and one execution. "Acknowledging is not fixing."
5. Recovery (20 seconds). Start the sender again. On its next signal the incident closes. Back on the Overview, the strip keeps the red cell. "The failure stays in the record."

## Part 2: optional deep dive

Monitor management. Add a one-hour heartbeat monitor and show the one-time token dialog. "Only a digest is stored. Lose the token and you rotate it." Open its page and show the snippets, then Rotate token and confirm the old token now gets 401.

Overview semantics. Open the strip legend. Green is a successful check in that hour, striped grey is unknown and does not count as healthy, and dashed means no data. Edit the Public example site's target. Because it changes the target, Sentinel asks for confirmation when an incident is open, starts a new revision and says the figures now cover only the current configuration.

Safety boundaries. Show Stop execution: it blocks responses while monitoring continues. Try to add `http://127.0.0.1:4317` as a target and show the refusal. Sign in as a viewer in a private window and show that controls are disabled.

Backups. Run `deploy/backup-run.sh` with `SENTINEL_DB` set and a scratch `SENTINEL_BACKUP_DIR`, then list the directory: an `hourly-<time>.db` and its `.json` checksum. Run `npm run restore` into a new path and open the copy. The script sends its heartbeat only after the backup exists.

Cloud status. With the VM running, run `ssh <user>@<vm-address> systemctl status sentinel sentinel-backup.timer` and `journalctl -u sentinel -n 20 --no-pager`, then open the dashboard through the tunnel described in [DEPLOYMENT.md](DEPLOYMENT.md#reach-the-dashboard). Keep the VM's address out of the recording. Over a tunnel to a distant region, wait for each screen to finish loading before the next click.

## Owner acceptance to combine with the recording

These cannot be verified by Sentinel or by the code, so do them on camera or note them separately.

1. A real Telegram message arrives on your phone for an opened incident and for its recovery. Sentinel can only say that Telegram accepted it.
2. The laptop-off test. Run Sentinel on the VM, close the laptop, wait past a check interval, then reopen the tunnel and show that results were recorded while you were away. When Sentinel runs only on the laptop, a closed laptop means no monitoring, and the demo should say so.
3. The VM's power state and cost, read from the portal.

## Stop, resume and reset

| Step | Command | Expected state |
|---|---|---|
| Stop the sender | Ctrl-C in its terminal | Last signal stops moving. After about 90 seconds an incident opens. |
| Resume the sender | rerun the `demo-job.sh 30` command | The next signal closes the incident. |
| Stop the server | Ctrl-C in the `npm start` terminal | Clean exit. Requests and checks drain and SQLite closes. |
| Start it again | `npm start` with the same `SENTINEL_DB` | Monitors and history are back. |

Leave nothing running afterwards. A stopped sender cannot spam anyone, but a configured Telegram bot with a sender in a loop could, so stop both when you finish.

To start over, point `SENTINEL_DB` at a new path under `~/.local/share/sentinel-demo/`, or stop the server and move the old demo database aside. Do this only for the disposable demo database. Never reset your real one.

## Sample mode, with no setup

`npm run build && npm start` with no environment variables, then choose Open operator workspace. The synthetic banner and the tag "Offline · fictional" appear wherever sample data does. The older walk through Public API, Edge certificate, the approval dialog and the read-only session still works and is covered by `scripts/browser.mjs`.

## If asked

Why no AI? A deterministic system can be tested exactly, and the approval step is the point of the project. What does the approval prevent? Replaying a token, changing the arguments after review, acting on stale evidence and acting while the kill switch is on, and each has a test. What if the VM dies? Sentinel cannot report that. A second watcher elsewhere would, and it is not built. Is it secure? It has a threat model and tests for the boundaries I thought of. Nobody else has reviewed it.

Proof files: `evidence/real-overview.png`, `real-incident.png`, `real-recovered.png` and `real-detail.png` come from a real run. `workspace-1440.png`, `approval-review.png`, `approval-denied.png` and `executed-audit.png` come from the scripted browser journey, which `npm run browser` regenerates in a temporary database.
