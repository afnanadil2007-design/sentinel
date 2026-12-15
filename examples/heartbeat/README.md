# Heartbeat examples

A heartbeat tells Sentinel that a job finished. Send one as the last step of the job, after the job has checked its own result. If the job fails or hangs, nothing is sent, and Sentinel opens an incident once the expected interval plus the grace period has passed.

Create a heartbeat monitor in the dashboard first. It shows the monitor id and a token once. Save the token to a file that only you can read:

```bash
umask 077
mkdir -p ~/.config/sentinel && cat > ~/.config/sentinel/hb-token   # paste the token, press Enter, then Ctrl-D
```

Every example reads three settings from the environment and never takes the token from the command line:

| Variable | Meaning |
|---|---|
| `SENTINEL_URL` | Address of the heartbeat ingress your job can reach, for example `http://127.0.0.1:4318` on the same machine. |
| `SENTINEL_HB_ID` | The monitor id from its page, for example `ui-nightly-backup-1a2b3c`. |
| `SENTINEL_HB_TOKEN_FILE` | Path of the token file. The examples refuse a file that other users can read. |

`SENTINEL_RUN_ID` is optional. Sentinel counts a repeated run id once, so a retry does not look like two runs.

| File | Use |
|---|---|
| `curl-ping.sh` | Shell, cron and systemd. Needs curl. |
| `python-ping.py` | Python 3, standard library only. |
| `node-ping.mjs` | Node 18 or newer, no packages. |
| `demo-job.sh` | A small real job for a demonstration: appends a line to a ledger, checks that the ledger grew by exactly one line, and only then reports. `./demo-job.sh 30` runs it every 30 seconds. Stop it and watch Sentinel notice. |
| `cron.example` | A crontab line where `&&` makes the heartbeat depend on the job's exit status. |
| `sentinel-demo-job.service`, `.timer` | A systemd user service and timer with the same pattern. |

What Sentinel checks on each request: a `Bearer` token, compared by SHA-256 digest. The client's clock is never used. An unknown monitor, an archived monitor and a wrong token all get the same 401 answer. A paused monitor answers 409 to a valid token. A rotated or revoked token stops working immediately.

Tests in `test/examples.test.ts` run each script against a real server, including the refusal of a loose token file and the idempotent retry.
