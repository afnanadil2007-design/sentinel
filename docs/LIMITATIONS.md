# Known limits

## Not done or not verified

- Real messages have been sent from the VM and accepted by Telegram. Retries after a provider rate limit and a duplicate after a lost acknowledgement have been exercised only against a recording transport.
- The laptop-off run passed on 20 December 2026: with the laptop shut down, the VM sent an alert and a recovery message and the phone received both ([record](VERIFICATION.md#laptop-off-run-20-december-2026)). It was a single run, and the job that went quiet was a demo sender on the VM itself.
- The owner approved a response by hand on the live system on 23 December 2026 ([record](VERIFICATION.md#owner-acceptance-walkthrough-23-december-2026)). It acknowledged an incident. Sentinel has no action that repairs or restarts a monitored service.
- Sentinel has run on one VM since 16 December 2026, with manual checks on 16, 20 and 23 December. No uptime or accuracy figure has been measured, and a week of light use says nothing about months. A rollback has been applied only in a scratch directory.
- Uptime figures in the screenshots come from a run of a few minutes. They are not a measure of availability over time.
- No independent security review, load test, endurance test or production memory measurement exists. Do not treat Sentinel as production-ready.

## Product limits

- Sign-in is a username and password with no multi-factor step. Five failed attempts lock an account for five minutes, which also lets anyone who reaches the dashboard lock the owner out briefly. Local mode's role picker proves nothing about identity, so keep local mode on loopback.
- Every request refused with 401 or 403 writes one audit row, and audit rows are kept forever. Repeated bad requests therefore grow the database. Only someone who can already reach the loopback ports can cause this today. Add a limit on those rows before exposing the heartbeat ingress to a network.
- While a deployment is deallocated, nothing is checked, heartbeats get no answer and no alert is sent. After a restart there is a gap in the history, and heartbeat monitors whose deadlines passed raise incidents.
- One process, one SQLite file, one machine. There is no high availability. A monitor on the machine it watches cannot report that the machine is gone, so a second watcher elsewhere is needed for that and is not built.
- Heartbeats are bearer tokens. Someone holding a token can report success for that one job until it is rotated. Tokens are not bound to a source address.
- The heartbeat ingress is not exposed beyond the machine by default. Receiving heartbeats from other hosts needs a TLS proxy and one firewall rule, which are not part of the default setup and are untested.
- A missed heartbeat shows that a signal did not arrive. It does not show why. The incident text says this and Sentinel does not guess a cause.
- HTTP checks read the status line and discard the body, so a page that answers 200 with wrong content looks healthy. Redirects are not followed and count as failures. There is no multi-step or browser check.
- Latency is the time of one request from one place. Heartbeat monitors have no latency and show "Not measured".
- Telegram is the only notification channel. Delivery is at least once, so a rare duplicate is possible. There is no email, SMS, phone call or on-call schedule, and no escalation if nobody reads the message.
- Incident alerts are queued before Telegram is configured, so configuring a bot sends those from the previous 24 hours unless you discard them first.
- The agent proposes acknowledgement only. A trusted internal caller can construct a 5 or 15 minute schedule-pause proposal, but no HTTP or UI path creates one. There are no restart, deployment, shell, payment or destructive actions. An acknowledgement is not a repair.
- Retention removes operational noise after 7 to 365 days (30 by default). The audit log and incident evidence are kept forever and there is no disk quota. SQLite's synchronous work can block under heavy load.
- While a heartbeat stays overdue it records a failing observation every 30 seconds to 5 minutes (its interval, within those bounds). Those observations belong to the open incident, which retention never prunes, so a monitor left overdue for weeks adds thousands of rows. Archive or fix a dead job rather than leaving its incident open.
- A monitor limit applies: 50 live monitors, 20 from files. Intervals run from 10 seconds to one day for HTTP and TLS checks. A `timeoutMs` in the monitor file is ignored, so file monitors use the 5 second default.
- While the dashboard waits for the server to answer a button press, it ignores other presses, including navigation. Over a slow SSH tunnel a click can appear to do nothing and has to be repeated.
- Restoring from an hourly backup can leave `-wal` and `-shm` files beside it, which pruning does not remove.
- Observations record that a check ran from this machine. DNS answers can differ between places, and a target that is reachable from the VM may not be reachable from a user.

## Evaluation limits

- There is no real model, provider adapter or learned router. The engine is deterministic, so no model quality or injection-resistance figure exists.
- The 24 evaluation scenarios are synthetic. They test state transitions and refusals, not real-world accuracy.
- Numeric token checks cannot establish full semantic correctness. Contradiction detection is narrow. The verification module is reusable without Kosh, and no Kosh code was built or required.
- Browser automation checks effective CSS widths from 320 to 1440 pixels, reduced motion, focus order and computed contrast for the views it renders. It is not a physical-device test, a screen-reader test, a check of browser-chrome zoom or a complete WCAG audit. Contrast was computed for the rendered states, not for every possible data combination.
- Synthetic TLS fixtures are public test keys copied with attribution. No user credentials, customer records, existing databases or original logs were copied.

## Migration and history

- Version 1 did not record episode or target ownership. Migration keeps that ambiguity instead of guessing, so legacy records cannot ground a new response. Migrations were tested on synthetic v1 and v2 databases, not on the owner's existing databases.
- A database from a newer Sentinel is refused. The only way back is a restore of a pre-upgrade backup.
- Stale acknowledgement has no override. A static sample snapshot ages out. Use a new database path for a fresh demonstration instead of deleting an existing one.
- Reachable-history credential scanning is bounded and is not proof that no secret exists. The earlier review ZIP must not be published. Only a verified tracked-file archive is meant for sharing.

## Next steps worth taking

Put a second independent watcher outside the VM, then ask for an independent review of the sign-in, heartbeat and egress boundaries.
