# Architecture and decisions

```text
Browser → loopback HTTP API → session / scope / same-origin checks
                        ├─ read evidence → deterministic response proposal
                        ├─ review → HMAC approval → conditional one-use claim
                        │                         └─ bounded DB action + audit, one transaction
                        └─ configured scheduler → public DNS validation → pinned HTTP/TLS
                                                 └─ observation → incident lifecycle
                                       SQLite, WAL, migrations
```

| Owner | Modules | Boundary |
|---|---|---|
| Persistence | `src/store.ts`, `migrations.ts` | Typed records, real foreign keys, partial unique active-incident index, write transactions, lease claims, immutable audit triggers. |
| Monitoring | `src/network.ts`, `scheduler.ts`, `lifecycle.ts`, `config.ts` | Only configured public HTTP/TLS destinations; no response body ingestion. Samples are excluded in the claim SQL before LIMIT. |
| Reasoning | `src/agent.ts`, `verification.ts` | Deterministic evidence assembly, fixed validated tools, fenced data. Pure verification is portable and does not import Kosh. |
| Policy | `src/policy.ts`, `schema.ts` | Hard L2 ceiling; no autonomous action path. Approval bound to frozen canonical reviewed context and approving session; DB actions only. |
| API | `src/server.ts`, `main.ts` | Loopback-only, Host checks, explicit asset paths, protected reads/mutations, controlled lifecycle. |
| UI | `web/app.ts`, `views.ts`, `dom.ts`, `styles.css` | Escaped text templates, semantic buttons/tabs/details/dialog; three separately owned modules, no frontend framework runtime. |
| Evidence | `test/`, `evaluation/`, `scripts/browser.mjs` | Synthetic fixtures and reproducible regression checks, kept separate from production/model claims. |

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
11. **Local demo sessions over pretend production login.** A person at loopback may select an operator role explicitly. Roles restrict issued sessions; they do not authenticate a real identity. Do not expose the listener or forward it publicly. Identity-backed login is required before shared access.
12. **Fresh project history, preserved source repositories.** Existing histories and dirty files remain untouched. Attribution records source commits, reused code/patterns and deliberately excluded systems.

Target revision and episode ownership, schema compatibility, snapshot digest fields and freshness formulas are specified in [EVIDENCE-POLICY.md](EVIDENCE-POLICY.md). A superseded worker cannot change its replacement revision’s schedule or lease.
