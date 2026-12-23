# Demonstration runbook

One recording of about eight minutes against a deployed Sentinel, plus the laptop-off test and a version that needs no VM. Nothing in it is staged: the clock, the checks, the alerts and the approval are real.

The commands assume `sentinel-vm` from [On-demand Azure operation](../README.md#on-demand-azure-operation), an SSH alias `<vm>` for the server and Telegram configured on it.

## Once, before the first recording

The demo uses its own heartbeat monitor so that no real monitor is disturbed.

1. In the dashboard, add a heartbeat monitor called "Acceptance demo job", expecting a signal every 1 minute with 30 seconds of grace. Pause it straight away.
2. On the VM, save its id in `/etc/sentinel/demo-hb-id` and its one-time token in `/etc/sentinel/demo-hb-token`, both owned by `sentinel` with mode 0400.
3. Install the helper: `sudo install -m 0755 /opt/sentinel/current/deploy/demo.sh /usr/local/bin/sentinel-demo`.

Check it with `ssh <vm> sudo sentinel-demo status`. It should say `paused`.

## Before pressing record

- Start the VM at least 15 minutes early (`sentinel-vm start`), then run `sentinel-vm health`. A VM that has been off for a while may send an alert and a recovery for its own backup monitor. Let that finish off camera.
- Open the tunnel in its own terminal (`sentinel-vm connect`) and sign in at http://127.0.0.1:4317. Do not record the sign-in.
- Arrange three things: the browser at 1440 pixels wide, a second terminal with a large font, and your phone showing the bot chat (mirrored, or filmed).
- Turn off other notifications. Clear the terminal. Check that no window shows an IP address, a username, a token, a password, the Azure portal's account menu or your Telegram profile.
- Over a tunnel to a distant region, let each screen finish loading before the next click.

## Recording order

Times are approximate. The two waits of about 90 seconds can be cut in editing.

### 1. The live dashboard (0:00)

**Show** the Overview: the HTTP check, the TLS check and the hourly backup monitor, all healthy, and no open incidents.

**Say** what Sentinel is in two sentences, and that everything on screen is being checked from a VM right now. Point at the TLS row's days remaining, and at the backup row: Sentinel is watching its own backups.

### 2. A job reporting in (0:45)

**Do:** Monitors → Acceptance demo job → Resume. Then, in the second terminal:

```bash
ssh -t <vm> sudo sentinel-demo beat
```

**Expect:** `heartbeat accepted` every 20 seconds, and the monitor turns Healthy.

**Say:** this is standing in for a cron job. Its last step is one authenticated request. Sentinel knows nothing else about it.

### 3. The job goes quiet (1:45)

**Do:** press Ctrl-C in the second terminal. Talk through the architecture diagram while you wait.

**Expect:** about 90 seconds after the last accepted heartbeat, an incident opens and an `ALERT [P2] Acceptance demo job` message arrives on the phone. Show the phone.

**Say:** Sentinel cannot know that the job died. It knows that a signal did not arrive by a deadline, and the message says exactly that.

### 4. Evidence and approval (3:30)

**Do:** Incidents → open the incident. Read the evidence. Choose Assemble response, then Review response. Pause on the dialog, then choose Approve and execute. Open the incident's audit history.

**Expect:** the incident changes to `acknowledged` (the dashboard shows "Investigating"), and the audit shows one approval and one execution under your name.

**Say:** the approval is bound to this action, these arguments, this evidence and my account. It works once and expires in five minutes. Acknowledging records that a person has it. It fixes nothing.

### 5. Recovery (5:00)

**Do:** run the same `beat` command again.

**Expect:** the incident resolves on the first accepted heartbeat, and a `RECOVERED` message arrives on the phone. Show both.

**Then, in this order:** pause the monitor in the dashboard, and only then press Ctrl-C. If you stop the sender first, you have 90 seconds before it raises a second incident.

### 6. It survives a restart (6:00)

**Do:**

```bash
ssh <vm> sudo systemctl restart sentinel
sentinel-vm health
```

Reload the dashboard.

**Expect:** healthy within a few seconds, still signed in, and the incident, its evidence and the audit history unchanged.

**Say:** all state is in one SQLite file. Sessions are rows in it, which is why the login survived.

### 7. Pause and resume (7:00)

**Do:**

```bash
sentinel-vm stop
sentinel-vm status
sentinel-vm start
sentinel-vm health
```

**Expect:** a backup, then `deallocated`, then `running`, then the same healthy output as before with nothing reinstalled. When this was tested, stopping took 44 seconds and starting took 55 until Sentinel answered. Cut the waits. Azure is not always this quick.

**Say:** between demos the VM is deallocated. Compute is released, the disk is kept. While it is off, nothing is monitored.

### 8. Close on the decisions (7:45)

Pick three and keep each to two sentences: why the proposal engine is deterministic, why alerts go through an outbox, and what deploying found that the tests had not (the README lists three bugs). End on a limitation: one VM cannot tell you that it is down.

## Clean up after recording

```bash
ssh <vm> sudo sentinel-demo status     # the monitor should be paused, with no open incident
sentinel-vm stop                       # only if you are finished for the day
```

If the monitor is not paused, run `ssh <vm> sudo sentinel-demo pause`.

## If something goes wrong on camera

| What you see | What to do |
|---|---|
| `the demo monitor is paused` | Resume it in the dashboard, or run `ssh <vm> sudo sentinel-demo resume`. |
| No incident after two minutes | `ssh <vm> sudo sentinel-demo status`. If it says paused, it was never being watched. |
| Incident opened but no message | Open Notifications. A failed or waiting row shows Telegram's answer and the attempt count. |
| Review response is disabled | The evidence or the proposal has aged out. Choose Assemble response again. |
| The tunnel drops | Run `sentinel-vm connect` again. If it will not open, your public IP has probably changed; update the SSH rule. |

## Screenshots worth keeping

For the README and a portfolio, four are enough:

1. The Overview with every monitor healthy.
2. An open incident with its evidence visible.
3. The review dialog, before Approve and execute is pressed.
4. The phone, showing an ALERT and its RECOVERED message together.

Crop out the browser's profile icon and the phone's status bar and contact details.

## Laptop-off test

This shows that monitoring and alerting do not depend on the machine you administer from. The VM stays running for the whole test and only the laptop goes off.

It is a different test from pausing and resuming the VM. That one shows that Sentinel recovers after the monitor itself was off, and proves nothing about this.

It takes 27 minutes and runs entirely on the VM.

1. Check that `sentinel-vm status` says running.
2. Start the run: `ssh <vm> sudo sentinel-demo laptop-off`
3. Shut the laptop down within five minutes and leave it off. Suspending or closing the lid does not count.
4. Watch your phone. An ALERT should arrive after about 8 minutes and a RECOVERED message after about 21.
5. After half an hour, turn the laptop on and compare the two records:

   ```bash
   last -x shutdown reboot | head -4        # when the laptop went off and came back, in local time
   ssh <vm> sudo sentinel-demo status       # when each message was sent, in UTC
   ```

It passes if both messages reached the phone and both were sent between the laptop's shutdown and its next boot. The run pauses the demo monitor by itself when it ends. To abandon it early, run `ssh <vm> sudo sentinel-demo cancel`.

## Without a VM

The same flow runs on a laptop, without Telegram. Use a disposable database.

```bash
nvm use && npm ci --ignore-scripts --no-audit --no-fund && npm run build
export SENTINEL_MODE=cloud SENTINEL_HEARTBEAT_PORT=4318
export SENTINEL_DB="$HOME/.local/share/sentinel-demo/sentinel.db"
mkdir -p "$(dirname "$SENTINEL_DB")"
npm run auth -- create demo operator
npm start
```

Add a heartbeat monitor (every minute, 30 seconds of grace), save its token to a file only you can read, and run the sender in a second terminal:

```bash
SENTINEL_URL=http://127.0.0.1:4318 SENTINEL_HB_ID=<monitor id> \
  SENTINEL_HB_TOKEN_FILE=<path to the token file> examples/heartbeat/demo-job.sh 30
```

Ctrl-C makes the job go quiet and running it again brings it back. Scenes 3 to 5 are otherwise identical. For a look at the interface with no setup at all, run `npm run build && npm start` and choose the sample operator workspace.

## If asked

*Why no AI?* A deterministic system can be tested exactly, and the approval step is the point of the project.

*What does the approval prevent?* Replaying a token, changing the arguments after review, acting on stale evidence and acting while the kill switch is on. Each has a test.

*What if the VM dies?* Sentinel cannot report that. A second watcher elsewhere would, and it is not built.

*Is it secure?* It has a threat model and tests for the boundaries I thought of. Nobody else has reviewed it.
