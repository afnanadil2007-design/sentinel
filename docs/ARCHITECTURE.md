# Architecture and decisions

```text
Browser ─(SSH tunnel)→ dashboard/API (loopback) → session / scope / same-origin checks
                        ├─ overview, monitor management, notifications (read and change)
                        ├─ read evidence → deterministic response proposal
                        ├─ review → HMAC approval → conditional one-use claim
                        │                         └─ bounded DB action + audit, one transaction
                        └─ scheduler → egress policy → public DNS validation → pinned HTTP/TLS
Job ─ POST /hb/<id> + bearer token → heartbeat ingress (own loopback listener)
                                          └─ signal → deadline check
every path above ends in: observation → incident lifecycle → outbox (same transaction)
                                                              └─ dispatcher → Telegram
                                  SQLite, WAL, migrations (schema 3)
```

The README has the same picture as a rendered diagram.

| Owner | Modules | Boundary |
|---|---|---|
| Persistence | `src/store.ts`, `migrations.ts` | Typed records, real foreign keys, partial unique active-incident index, write transactions, lease claims, immutable audit triggers. |
| Monitoring | `src/network.ts`, `scheduler.ts`, `lifecycle.ts`, `config.ts` | Only configured public HTTP/TLS destinations; no response body ingestion. Samples are excluded in the claim SQL before LIMIT. |
| Monitor management | `src/monitors.ts` | Create, edit, pause, resume, archive and take over. Validation, revision rules, the egress policy and its probe-time guard. |
| Heartbeats | `src/heartbeat.ts` | Credential issue, rotation and revocation, signal acceptance, deadline arithmetic, overdue observations. |
| Notifications | `src/notify.ts` | Durable outbox, dispatcher with bounded retry, Telegram transport, message text. |
| Identity | `src/auth.ts`, `scripts/auth.ts` | Scrypt users, database sessions, sign-in rate limit, account commands. |
| Runtime | `src/runtime.ts`, `limits.ts` | Environment parsing that fails closed: bind rules, origins, proxies, secret files. |
| Overview | `src/overview.ts` | Counts, per-monitor state, the 24 hour strip and availability, computed only from measured results. |
| Deployment | `deploy/` | Unit files, installer, rollback, hourly backup, release packaging. |
| Reasoning | `src/agent.ts`, `verification.ts` | Deterministic evidence assembly, fixed validated tools, fenced data. Pure verification is portable and does not import Kosh. |
| Policy | `src/policy.ts`, `schema.ts` | Hard L2 ceiling; no autonomous action path. Approval bound to frozen canonical reviewed context and approving session; DB actions only. |
| API | `src/server.ts`, `main.ts` | Loopback-only, Host checks, explicit asset paths, protected reads/mutations, controlled lifecycle. |
| UI | `web/app.ts`, `views.ts`, `live.ts`, `dom.ts`, `styles.css` | Escaped text templates, semantic buttons/tabs/details/dialog, no frontend framework runtime. `live.ts` holds the Overview, monitor and notification views and imports only types and `dom.ts`. |
| Evidence | `test/`, `evaluation/`, `scripts/browser.mjs`, `scripts/browser-live.mjs` | Synthetic fixtures and reproducible regression checks, kept separate from production/model claims. |

1. **One process, one local database.** The requested vertical slice does not justify JARVIS's seven-process business topology. SQLite's short synchronous writes keep state transitions understandable. Independent processes are still used in the approval race test. This is not a scalability claim.
2. **Fresh schema rather than copied migration history.** The source schema mixes commerce, growth and operations. Sentinel version 1 contains only the retained monitoring/policy concepts. Source JARVIS/Growth Engine databases are never opened. Sentinel v2 adds conservative migration of its own v1 data, with explicitly ambiguous legacy ownership; see EVIDENCE-POLICY.md.
3. **No autonomous consequential execution.** The agent may create a proposal. An operator must approve it and submit its matching signed token. Acknowledging an incident is a durable state change, not a claimed service repair.
4. **Consumption and effects share a transaction.** `BEGIN IMMEDIATE`, exact binding, conditional unused/unexpired UPDATE RETURNING, action update, proposal update and audit commit together. Any failure rolls them back. The separate-process race test verifies a single winner. This guarantee applies to database effects; there are no external action effects in this pass.
5. **Expiry uses server time.** Approval lifetime is at most five minutes; equality with expiry is rejected. Proposals older than 30 minutes or referencing ended episodes are refused. Interval-relative freshness and ownership are rechecked at approval and execution. Tokens cannot be transferred to another local session.
6. **Read-only sampling continues under the kill switch.** The switch stops approval/execution, not service observation. Paused monitors become eligible again after their approved duration. Scheduling leases and next-due times survive a process restart.
7. **DNS pinning over preflight-only validation.** Validate all A/AAAA addresses, then pin the connection while retaining hostname/SNI and certificate identity. Redirects fail the check rather than creating a second destination. HTTP bodies are discarded. See the cited research and local transport/TLS fixtures.
8. **Unknown is distinct from failure and health.** Policy-blocked/unavailable destination resolution yields unknown. A failed connection after destination validation yields a failing observation. Unknown resets confirmation streaks and never resolves an incident.
9. **Offline determinism over a nominal model adapter.** This pass measures state transitions and refusal boundaries without downloading models or claiming LLM behavior. `verification.ts` keeps exact numeric tokens, patterns, contradiction checks and shingle similarity independently reusable. Numeric matching is not semantic truth verification.
10. **Browser-native UI over a dependency-heavy SPA.** The incident sheet needs clear state ownership and progressive disclosure, not a component framework. The entire runtime uses Node built-ins; development tools are locked. Static modules and self-hosted fonts keep network behavior inspectable.
11. **Two deployment modes.** Local mode keeps the demonstration role picker and the synthetic sample workspace for exploring the approval flow without credentials. Cloud mode removes both: it has real accounts, no sample seeding, and a start-up check that refuses a public bind, a wildcard bind, an environment proxy or a relative database path. The role picker proves nothing about identity, so it does not exist where identity matters.
12. **Fresh project history, preserved source repositories.** Existing histories and dirty files remain untouched. Attribution records source commits, reused code/patterns and deliberately excluded systems.

13. **Heartbeats prove arrival, not success.** A job reports after it has checked its own work, and Sentinel treats silence past the deadline as evidence that a signal did not arrive. The deadline is the later of the last signal and the moment the monitor was activated, plus interval plus grace, and a monitor is overdue only strictly after it. The server clock is the only clock, and a backward step cannot move a deadline earlier. One overdue observation opens an incident, because waiting for a second one would only delay the alert by a full interval. HTTP and TLS keep their two-result rule because a single failed request is common noise.
14. **Per-monitor credentials, stored as digests.** Each heartbeat monitor has its own 32-byte token, shown once and kept as a SHA-256 digest. A token this long and random does not need a slow hash. A leaked token affects one job and is replaced by rotating it. The bearer header is the only carrier, so tokens stay out of URLs, logs and referrers. Unknown and wrong tokens get the same answer so the endpoint does not reveal which monitors exist.
15. **A separate listener for the ingress.** The ingress serves one route and nothing else, so exposing it later does not expose the dashboard, its session cookie or its API. Both listeners share one process and one store.
16. **Notifications through an outbox.** An incident event and its outbox row commit together, so a crash cannot lose an alert or send one for a change that rolled back. A dispatcher delivers from the outbox, in order per incident, with bounded retries and expiry. The cost is at-least-once delivery. Exactly-once delivery to a third party is not achievable without the third party's cooperation, and a duplicate alert is the safer failure than a missing one.
17. **Egress policy checked at probe time.** Validating a target when it is saved is not enough, since the policy or the stored data can change later. The scheduler's probe is wrapped so every probe re-validates the target against the current policy, and a refused target yields an unknown observation with an explanation instead of a request. File monitors skip the port list, because the owner wrote them, but still obey the host list.
18. **Availability counts only what was measured.** The strip and percentage use verified observations of the monitor's current revision. Unknown results are excluded from the denominator, samples show no percentage, and a monitor with no measured checks shows "Not measured". An empty cell and a green cell mean different things.
19. **Releases are tarballs and rollback is a symlink.** `package.sh` builds from a clean commit, `install.sh` verifies the checksum and switches a symlink after taking a backup, and `rollback.sh` switches it back. Nothing deletes a release, database or backup. The older code refuses a newer schema, so a rollback after a schema change restores the pre-deploy backup and moves the database in use aside.

Target revision and episode ownership, schema compatibility, snapshot digest fields and freshness formulas are specified in [EVIDENCE-POLICY.md](EVIDENCE-POLICY.md). A superseded worker cannot change its replacement revision’s schedule or lease.
