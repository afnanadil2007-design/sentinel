# Verification ledger

## Owner acceptance walkthrough: 23 December 2026

Passed. The owner drove the deployed VM by hand, signed in with their own operator account, and received both Telegram messages on their iPhone. The times below are from the VM's audit log and notification outbox.

| Step | UTC | IST |
|---|---|---|
| Demo monitor resumed, heartbeats sent | 10:01:50 | 15:31:50 |
| Heartbeats stopped; incident opened by the scheduler | 10:04:50 | 15:34:50 |
| ALERT accepted by Telegram, attempt 1 | 10:04:51 | 15:34:51 |
| Response assembled | 10:06:12 | 15:36:12 |
| Exact action, arguments and evidence reviewed; approved and executed | 10:06:49 | 15:36:49 |
| Heartbeat restored; incident resolved | 10:07:20 | 15:37:20 |
| RECOVERED accepted by Telegram, attempt 1 | 10:07:21 | 15:37:21 |
| Demo monitor paused | 10:08:41 | 15:38:41 |

The action was `incident.acknowledge`. The audit log has one approval and one execution for the incident, and the approval is marked used. The incident moved to `acknowledged`, which the dashboard labels "Investigating". Acknowledging repaired and restarted nothing: the incident resolved only when a valid heartbeat arrived again.

An earlier run the same day, from 08:48 to 09:00 UTC, went through the same steps with the same outcome.

This covers one heartbeat monitor whose sender ran on the VM. A replay of a used approval was not attempted by hand; the automated tests and the 16 December acceptance run cover it.

## Laptop-off run: 20 December 2026

Passed. `sudo sentinel-demo laptop-off` ([procedure](DEMO.md#laptop-off-test)) ran on the VM with the administering laptop shut down. The run sends heartbeats for the demo monitor from the VM itself, goes quiet for 15 minutes and then sends again.

| Event | UTC | IST |
|---|---|---|
| Laptop shut down | 14:07 | 19:37 |
| VM sent the ALERT | 14:14:24 | 19:44:24 |
| VM sent the RECOVERED | 14:28:13 | 19:58:13 |
| Laptop started again | 15:18 | 20:48 |

The owner reported the send times and confirmed that the phone received both messages. The laptop's boot log (`journalctl --list-boots`) agrees with the other two times: its last entry before the gap is at 19:37:29 IST and the next boot begins at 20:48:30 IST.

This was one run of one missed heartbeat. The sender that went quiet was on the VM, so the run says nothing about heartbeats from another host or about behavior over days.

## Final acceptance: 16 December 2026

The server on the VM is revision `0323721`. Later commits add the Azure power script, the demo helper, their tests and documentation, and change no server code.

| Check | Result |
|---|---|
| Backend and script tests | 173 of 173 |
| Evaluation | 24 of 24 scenarios |
| Browser journeys, local Chrome | 67 and 59 assertions |
| Dependencies | `npm audit`, 0 vulnerabilities |
| Deallocate | `deploy/azure.sh stop` ran a backup, deallocated the VM and confirmed the power state, in 44 s. Running it again changed nothing. `health` while deallocated exited 4 and said the VM could not be reached |
| Start after 18 minutes off | Sentinel answered healthy 55 s after `deploy/azure.sh start`, with no manual step |
| Nothing recorded for the gap | 0 observations and 0 check runs between shutdown and boot. The overdue HTTP check ran 12 s into the new boot |
| Deadline that passed while off | A heartbeat was sent seconds before deallocating, so its deadline passed with the VM off. The incident opened 12 s into the new boot, and Telegram accepted the ALERT one second later, on the first attempt |
| Recovery | The next heartbeat resolved the incident. Telegram accepted the RECOVERED message 3 s later, on the first attempt |
| Backup due while off | The hourly run due at 13:00 UTC ran at 13:02:35, 35 s after the boot began |
| Data across the pause | Integrity check `ok`. All 188 audit rows from before the pause byte-identical. Same accounts, SSH settings and secret-file permissions |
| Service restart | Answering again within 3 s. Monitors, incidents, outbox, observations and audit history identical, and the existing signed-in session unchanged |
| `status`, `start`, `connect` | Run against the VM. `start` on a running VM changed nothing. `connect` reached the dashboard through the tunnel and closed cleanly |
| Scheduled backup, restored | A file the timer had made unattended restored to a new path: integrity `ok`, schema 3, audit history identical to the live database |
| SSH forwarding | Local forwarding only. A remote forward is refused |
| Laptop-off run | Not done that day. Its command was started on the VM, kept sending with no SSH session open and was cancelled before it could alert. Pausing the VM, above, is a different test. The run [passed on 20 December](#laptop-off-run-20-december-2026) |

What Sentinel can verify about a notification is that Telegram accepted it. Whether it reached a phone is for the owner to confirm. During this acceptance the incident was not acknowledged by hand; the owner [did that on 23 December](#owner-acceptance-walkthrough-23-december-2026). Approval, single use and a refused replay were exercised on the VM in the earlier acceptance run below, with a test account.

Configuring the bot found a third defect that only deployment could have. Node gives each resolved address 250 ms to accept a connection before it tries the next. Connecting to Telegram from this region took about 280 ms, and the VM has no IPv6 route, so every send failed and a healthy HTTP target looked down. Fixed in `0323721`, with tests, including for the empty error message the failure had been recorded with. [Hosted checks passed](https://github.com/afnanadil2007-design/sentinel/actions/runs/49796923038).

## Deployment verification: 16 December 2026

This section was written earlier the same day, before Telegram was configured.

Running revision `6fd5572`. The VM is an Azure `Standard_B2ats_v2` (2 vCPU, 1 GiB) with Ubuntu 24.04.5 and Node 22.23.2. The live checks below ran on `06cc834` unless the row says otherwise. `6fd5572` differs from it by one fix to how the monitor file is read.

| Check | Revision | Result |
|---|---|---|
| Backend tests | `6fd5572` | 154 of 154 |
| Evaluation | `6fd5572` | 24 of 24 scenarios |
| Browser journeys, local Chrome | `6fd5572` | 67 and 59 assertions |
| Dependencies | `6fd5572` | `npm audit`, 0 vulnerabilities |
| Hosted checks | `6fd5572` | [Actions run 49773034159](https://github.com/afnanadil2007-design/sentinel/actions/runs/49773034159) passed |
| Release package | `6fd5572` | Two builds from clean clones were byte-identical. SHA-256 `e2043e91b30de838b866f4d59ee0a3eaa226cdb814dcf7bee661beb6d71df43b` |
| Exposure | `06cc834` | From the allowed address, TCP 22 answered and 80, 443, 4317 and 4318 did not. The dashboard and ingress listened on loopback only |
| Acceptance through an SSH tunnel | `06cc834` | 83 of 83 checks against the deployed service: sign-in and its refusals, Host and Origin checks, listener separation, a missed heartbeat (incident opened 4 s after the deadline) and its recovery, rejection, the kill switch, a single-use approval and its refused replay, a service restart, real HTTP and TLS checks made from the VM, narrow screens, viewer restrictions and sign-out. Telegram was not configured |
| Process kill | `06cc834` | After `SIGKILL`, systemd had it answering again in 6.1 s |
| Reboot | `06cc834` | One reboot. The service and backup timer started unattended, the database passed its integrity check with the same monitor, incident, user and outbox counts, and a scheduled check ran within a minute |
| Backups | `06cc834` | The timer fired on its own. A backup taken on the VM restored to a new path with integrity `ok` and schema 3. The backup heartbeat arrived after a real backup and did not arrive after a run that wrote no file |
| Upgrade | `6fd5572` | The shipped installer took a pre-deploy backup, switched releases and passed its health check. A file-configured TLS monitor was re-checked with its 7-day threshold |
| Rollback | `6fd5572` | Dry run on the VM named the right previous release. Not applied on the VM |

Deploying found two defects that the earlier rehearsals had not.

The account, backup and restore commands compared `import.meta.url` with `argv[1]`. Node resolves symlinks in the first and not the second, and an installed release is run through the `current` symlink, so all three exited 0 having done nothing, and the hourly job reported a backup that did not exist. Fixed in `06cc834`, with tests that run the commands through a symlink and a job that now checks for the file before it prunes or reports.

`warnDays` was never read from the monitor file, so every file-configured TLS monitor warned at 14 days. Fixed in `6fd5572`, with a test.

A scoped self-review with the `security-review` checklist covered both fixes and the VM's configuration (SSH settings, service account, file ownership and modes, and whether tokens appear in the journal) and found no release blocker. It was not an independent review.

Not verified at that point: real Telegram delivery and phone receipt, a laptop-off run, a rollback applied on the VM, heartbeats from another host, and behavior over days or under load. The sections above say which of these have been checked since.

## Release verification: 15 December 2026

Base revision `70eafad`. Date and time zone: 15 December 2026, Asia/Kolkata. The results below were produced on the working tree that became the release commit, so the commit hash is not repeated here. Git history identifies it and GitHub Actions records its hosted run. Machine-readable results are in [final-20261215.json](../evidence/final-20261215.json), and the browser suites write [browser.json](../evidence/browser.json) and [browser-live.json](../evidence/browser-live.json).

Environment: Node 22.23.2, npm 10.9.8, SQLite 3.51.3, Chrome 158.0.8127.107, Linux Mint (kernel 7.0.0-44-generic), systemd 255.

### Commands and results

| Check | Command | Result |
|---|---|---|
| Strict typecheck | `npx tsc -p tsconfig.json --noEmit` | Pass |
| Backend tests | `npm test` | 150 of 150 pass in 28 s (64 before this work) |
| Evaluation | `npm run evaluate` | 24 of 24 scenarios |
| Browser, original journey and sample Overview | `npm run browser` (first script) | 67 assertions, no unexpected console errors (64 before) |
| Browser, live monitoring journey | `npm run browser` (second script) | 59 assertions, three provoked console errors expected and nothing else |
| Dependencies | `npm audit` | 0 vulnerabilities (no runtime dependencies) |
| Whitespace | `git diff --check` | Clean |
| Secret scan | pattern scan of 162 candidate files and all 12 commits of history | Only `test/fixtures/tls/leaf.key`, the documented public TLS test fixture |

The scripted browser suites use an injected clock, a scripted probe and a recording notifier. They show that behavior and refusals are as designed and say nothing about real uptime. The unit and process tests include a real server started with a scrubbed environment, real heartbeats over HTTP, the shell and Python and Node senders, the backup script, and the install and rollback scripts run in a scratch root.

### Gates

| Gate | State | Evidence and limits |
|---|---|---|
| G0 Scope integrity | Pass | All work in the Sentinel repository (`main`, base `70eafad`, remote `afnanadil2007-design/sentinel`, private). No command targeted RegDelta or Kosh and every command used an explicit Sentinel path. This is established by how the commands were scoped. Those projects were not read to prove it. The owner databases in `data/` were not opened, and their modification times predate this session. |
| G1 Legacy and Azure | Partial, owner action | Local: eight JARVIS Compose containers stopped with restart disabled, volumes and image kept. Cloud: four routines disabled and seven scheduled workflows of the private Growth Engine repository disabled, nothing deleted, rollback commands kept in the owner's private notes. Azure: unverified. The CLI showed a cached subscription that returned `SubscriptionNotFound`, so credit, expiry, cost, any existing VM and its power state are unknown. |
| G2 Core regression | Pass | The original 64 backend tests, 24 scenarios and 64 browser assertions all still run and pass, inside the larger totals. Intentional changes: health now reports schema 3, Overview is now the landing view in both modes, "Configured observation" became "Live observation", and the browser script clicks the Incidents tab. |
| G3 Monitor management and Overview | Pass | Create, edit, pause, resume, archive and take over, with ownership rules, persistence, empty and unknown semantics, viewer refusal. Tests in `test/monitors.test.ts`, `test/overview.test.ts`, `scripts/browser-live.mjs`. Screenshots in `evidence/`. |
| G4 Heartbeats | Pass for VM-local transport | Real route, authenticated senders, miss, recovery, replay, rotation, revocation and restart persistence, tested and also observed in a real run (incident opened at 14:45:00 IST after a deliberate stop, closed on the next signal). Transport was loopback on one machine. Private off-host and public HTTPS were not tested. |
| G5 Notifications | Partial, owner action | Outbox, ordering, deduplication, backoff, expiry, failure visibility and secret handling pass against a recording transport and against the real `TelegramNotifier` with an injected fetch. No real Telegram message was sent, since no bot token or chat id was supplied. Phone receipt is not verified. |
| G6 Cloud | Blocked, owner action | No VM was created. Rehearsed instead: install, upgrade, rollback and rollback with database restore in a scratch root; `systemd-analyze verify` passes on the units and `systemd-analyze security` scores the service 1.3 (OK) offline; a transient systemd user unit survived `SIGKILL` and restarted in under eight seconds with its database intact. Boot and reboot behavior, external negative access tests, live cycles on a VM and the laptop-off run are pending. |
| G7 Security and recovery | Pass, self-review | A scoped self-review used the `security-review` and `code-review` skills over the changed files. It found and fixed: a bearer token placed in curl's arguments (four places), a heartbeat ingress that accepted a specific public bind address, wrong lockout documentation, an unvalidated release name, a failed heartbeat turning a good backup into a failed unit, and a valid heartbeat after a backward clock step being filed as historical so the incident stayed open (reproduced by a failing test first, then fixed). Negative tests cover authentication, the SSRF policy including probe time, approval replay and the refusal of unsafe binds, proxies and loose secret files. `npm audit` is clean. Backup and restore were exercised on a live database through a systemd oneshot. This was not an independent review. |
| G8 Documentation | Pass | README with a real screenshot, [DEPLOYMENT](DEPLOYMENT.md), [OPERATIONS](OPERATIONS.md), [SECURITY](SECURITY.md), [LIMITATIONS](LIMITATIONS.md), [ARCHITECTURE](ARCHITECTURE.md), [DEMO](DEMO.md) and this ledger. Every relative link resolves. The private interview context is kept outside the repository. |
| G9 Publication | See Git and Actions | The commit, its remote match and its hosted run are recorded by Git and GitHub, not repeated here. |

### Real run on a laptop

A cloud-mode server with the real clock ran as a transient systemd user unit, watching `example.org`, `www.iana.org` and its certificate, and a demo heartbeat job. HTTP checks returned 200 in roughly 140 to 180 ms and the certificate had 33 days left. Killing the server with `SIGKILL` led to an automatic restart, schema 3 and `PRAGMA integrity_check` returning `ok`. Stopping the demo job at 14:43:35 IST produced a heartbeat incident at 14:45:00, and restarting the job resolved it on its first signal. The red cell in `evidence/real-overview.png` is that event. The run lasted minutes and demonstrates behavior. It does not demonstrate availability over time. Screenshot review found and fixed four wording defects: "1 checks", "1 observations", "Configured observation" on a UI-created monitor, and an empty-state hint that told the user to configure monitors that already existed.

### Not verified

The Azure subscription, credit and cost. Deployment to a VM and its reboot behavior. Real Telegram delivery and phone receipt. A laptop-off run. Heartbeats from another host or over public HTTPS. An independent security review. Physical devices, other browsers, screen readers and a full WCAG audit. Behavior under load or over days.

## Earlier closeout: 25 October 2026

The private repository exists at [afnanadil2007-design/sentinel](https://github.com/afnanadil2007-design/sentinel).
The first hosted run at `e9c1988` passed backend/evaluation but failed the browser
focus check. `dd3c848` corrected the harness refresh timing race without changing
application behavior; [run 39582754932 passed](https://github.com/afnanadil2007-design/sentinel/actions/runs/39582754932).
A sanitized independent-checkout summary for that revision and the current local
closeout results are preserved in [closeout.json](../evidence/closeout.json).
The closeout adds three API tests: storage-schema health metadata, workspace mode
filtering and cookie-aware logout. Its counts are 64 backend tests, 24 deterministic
scenarios and 64 browser checks. The final commit is identified by Git history;
its hosted result is recorded in Actions, and its archive revision/checksum in the
external release manifest. The evidence records tested source hashes without requiring a self-referential commit hash.

## Historical correction pass — 21 October 2026

Date: 21 October 2026, Asia/Kolkata. All commands ran locally. No GitHub/Azure
service, production endpoint, LLM or deployment was contacted in this pass.

## Exact code and runtime

Independent checkout revision: **735e90ae2bdf4916ee64de1623d8280f2c50ce23**.
This was the application/test revision checked during the historical pass below.
The later `e9c1988` recorded its results; `dd3c848` then changed browser-test timing.
The existing `sentinel-e9c1988cdd7f.zip` remains an export of `e9c1988`, not current HEAD.

`.nvmrc` is exactly `22.23.2`; commands used the existing
`~/.nvm/versions/node/v22.23.2/bin` on PATH. Actual Node was **22.23.2**,
npm **10.9.8**, bundled SQLite **3.51.3**, installed Chromium
**151.0.7922.34**. Version equality was checked explicitly. `node:sqlite` emitted
its experimental warning; it was recorded and not treated as a failure.

## Reproduced failures

| Command / code | Actual result | Record |
| --- | --- | --- |
| Build + `node --test build/test/release.test.js` against original implementation `2763279` with new regressions | **0/14 passed**: evidence mixing, stale/unknown approval, reviewed-context mutation, terminal lifecycle and automatic pause all reproduced | `evidence/release-before.txt`; regression commit `ca21041` |
| Evaluation runner subprocess with wrong expected Fault/status/reason | **Failed as expected**: original runner incorrectly counted a 404 as the expected refusal | `evidence/evaluation-before.txt` |
| Missing-tool fixture regression against intermediate runner | **Failed as expected**: malformed fixture could still receive refusal credit | `evidence/evaluation-fixture-before.txt` |
| `node scripts/browser-baseline.mjs` | **Failed as expected** using historical frontend Git objects from `2763279`: 12px rationale, no queue hint, stale Review enabled | `evidence/frontend-before.json`, `frontend-before.txt` |
| Target-replacement scheduler regression before its fix | **Failed as expected**: new revision inherited the previous in-flight lease | `evidence/schedule-before.txt`; fix `5046bc1` |
| Intermediate concurrent backend/browser checks | Backend **57/58**, localhost redirect fixture exceeded 500ms under load; browser reopen also timed out in a separate concurrent run | `evidence/release-backend-concurrent-failure.txt`; failures were investigated, not called passes |
| Intermediate effective-width focus assertion | **Failed** because programmatic focus was incorrectly expected to produce a keyboard focus ring | `evidence/release-browser-focus-failure.txt`; final journey uses actual Tab navigation |

The local redirect fixture now has a 2000ms test budget; the runtime five-second
transport limit is unchanged. Final verification was sequential. Backend and
runner regressions were observed failing before their corresponding fixes.
Historical-frontend reproduction uses a current synthetic local API with old client
assets; it is UI evidence, not a replay of the old backend.

## Historical local results

| Command from `sentinel/` | Actual result | Record |
| --- | --- | --- |
| `npm test` | **61/61 passed**, strict build included | `evidence/release-tests.txt` |
| `npm run evaluate` | **24/24 passed**, 0 failed | `evidence/release-evaluate.txt`, `evaluation.json` |
| `npm run browser` | **64/64 checks passed**, no unexpected browser errors | `evidence/release-browser.txt`, `browser.json`, selected screenshots |
| `git diff --check` and local Markdown target check | Passed; no missing local targets | `evidence/static-checks.json` |
| `python3 scripts/release.py` | No credential-pattern/forbidden-path findings across reachable tracked history at tested revision | `evidence/release-secret-audit.json`; final archive reruns on closing HEAD |

Coverage includes v1 migration/idempotence without invented ownership; target
reconfiguration, recovery/new episodes and original-target API inspection;
triggering evidence; delayed old probes and lease isolation; freshness equality,
day-old and unknown evidence; snapshot/source/rationale mutation; exact argument,
actor, expiry, replay and four-process atomic claim; kill precedence and dispatcher
rollback; refusal status/reason/exception/fixture validation; transport/TLS and
backup/restore. No existing ignored local database was opened, reset or deleted.
Migration tests create an independent synthetic v1 database.

## Independent clean checkout

A separate local clone of the exact revision above used **its own** fresh offline
lockfile install, with no dependency symlink or adjacent source checkout. Because
the main filesystem filled earlier, the checkout and temporary test data used RAM
(`/dev/shm`). Each command's exit status was captured directly by subprocess.

| Command in independent checkout | Exit | Result |
| --- | ---: | --- |
| `npm ci --offline --ignore-scripts --no-audit --no-fund` | 0 | Four development packages installed from existing cache |
| `node node_modules/typescript/bin/tsc -p tsconfig.json` | 0 | Strict compilation |
| `node --test build/test/*.test.js` | 0 | **61 backend tests passed** |
| `node build/scripts/evaluate.js` | 0 | **24 deterministic scenarios passed** |
| `node scripts/browser.mjs` | 0 | **64 browser checks passed** |

Direct Node invocation avoids executing npm-bin links on the RAM mount; it uses
the same compiler/test/runner entry points as package scripts. Node pin equality,
a real local dependency directory and absence of source-code diffs after tests were
also verified. Full command arguments, timings and revision are recorded in
[`evidence/clean-checkout.json`](../evidence/clean-checkout.json); command output is
in `clean-offline-install.txt`, `clean-build.txt`, `clean-tests.txt`,
`clean-evaluate.txt`, and `clean-browser.txt` beside it.

Disk exhaustion interrupted two working-file writes. Last good built templates,
source context and regression evidence were preserved in RAM; both files were
recovered, restored, strictly compiled and included in all final checks above.
The user freed disk space. No unrelated files, caches or databases were removed.
The recovery is complete; disk exhaustion is not an unresolved release blocker.

## Design and browser method

Frontend-design preserved the technical folio. Impeccable used isolated A/B
assessments; the original dialog scrolling flaw was fixed and independently
rechecked. Its source detector produced one reviewed static-markup false positive.
CSP blocked its other-origin browser overlay; no overlay or weakened CSP is claimed.
Details, initial heuristic scores and remaining optional refinements are in
[`DESIGN-REVIEW.md`](DESIGN-REVIEW.md). No final heuristic score was invented.

Playwright inspected actual rendered screenshots at desktop, effective-width and
mobile sizes. The final harness applies **no CSS zoom**. 720×500 and 640×500 CSS
viewports exercise effective layout widths of 1440/1280 windows at 200%; this is
responsive reflow, not browser-chrome zoom or text-only enlargement. It asserts
stacked evidence/response widths, keyboard focus and review bounds separately
from document overflow. Review was exercised at 720×500, 390×844 and 320×780.
Selected desktop, mobile, reflow, stale, review, denial and audit captures are
tracked. Unknown/superseded/legacy UI tests intercept synthetic detail copies;
backend/API tests separately exercise actual lifecycle and provenance.

Only Chromium, emulated viewports and selected-view computed contrast were tested.
Physical devices, other engines, screen readers, complete WCAG conformance,
soak/load behavior, production authentication and real-model accuracy
remain unverified. Hosted CI was unverified at this historical point; see current status above. Deterministic evaluation is not a model benchmark.

## Preservation, archive and handoff

Original statuses were rechecked unchanged: JARVIS `production` remains ahead of
its cached origin by one, with its existing untracked `&1`, `.claude/settings.json`
and `.npmrc.backup`; Growth Engine `main` retains its two modified cleantext files
and untracked founder manual. All prior Sentinel commits remain ancestors. Source
repositories, existing ignored DBs, `.env` values and original logs were untouched.
Only Sentinel files changed. Owned Sentinel loopback review servers were stopped
cleanly, preserving their databases; no daemon, deployment or remote was created.

The final `python3 scripts/release.py --archive` scans reachable tracked history,
exports tracked HEAD only, and checks ZIP names and every file's bytes against Git.
It excludes `.git`, dependencies, build output, database/WAL, credentials and local
signing material. The only allowed private key is the deliberately public TLS
fixture, documented beside it. Pattern scanning is bounded, not universal proof
that every possible secret is absent. The earlier user-reported unsafe ZIP must
not be published and was not reused or certified safe.

At the end of this historical local pass there was no configured remote or
authorized push. The private repository and hosted runs were created later.
Current handoff instructions are in [`RELEASE.md`](RELEASE.md).
There are no unresolved blockers to the local release. External publication,
production use and stronger verification listed above remain outside this pass.

Older initial-test/design artifacts remain as dated history. Revision-specific counts are recorded above and in the linked evidence.
