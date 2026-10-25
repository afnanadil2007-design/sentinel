# Sentinel

A local-first incident workspace with evidence-bound human approvals. Monitor configured HTTP and TLS endpoints, inspect durable observations, and approve exactly one bounded response. Default samples run offline and are clearly labeled.

![Sentinel's incident workspace, showing synthetic evidence and a bounded proposed acknowledgement](evidence/workspace-1440.png)

This is a working local vertical slice extracted from JARVIS and Growth Engine concepts. It is **not deployed** and **does not run an LLM**. The local role selector is a demonstration facility, not proof of a person's identity. Keep the server on loopback.

## Run locally

Use the tested Node version in `.nvmrc` (22.23.2; bundled SQLite 3.51.3):

```bash
cd sentinel
nvm use
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm start
```

Open **http://127.0.0.1:4317** and choose an operator or read-only local session. Four synthetic monitors populate a fresh `data/sentinel.db`. Sample mode makes no outbound requests and requires no credentials, `.env`, model, Docker or adjacent repository. It never loads either source repository's configuration or database.

For an existing Node 22.23.2 installation without nvm, put that installation's `bin` on PATH. Dependencies are development tools only: TypeScript, Node types and Playwright Core. No build toolchain or framework runs in the browser.

## What works

- HTTP response and TLS expiry/trust checks against explicitly configured public endpoints; private/mixed DNS destinations and redirects are refused. Two failing observations open one incident; two healthy observations resolve it. Unknown remains distinct from healthy. [Monitoring tests](test/monitoring.test.ts), [TLS fixtures/tests](test/tls.test.ts).
- Durable scheduling with SQLite claims, expiring leases and crash recovery. Target revisions and incident episodes isolate evidence across reconfiguration and recovery. Removed/superseded targets invalidate unexecuted responses without deleting history. [Store](src/store.ts), [configuration](src/config.ts).
- Incident workspace with source payloads, timeline, uncertainty, proposed response, exact arguments and append-only audit history. [Browser journey](scripts/browser.mjs), [mobile screenshot](evidence/workspace-390.png).
- A fixed, validated tool boundary. The deterministic agent can read an incident and propose a response; it cannot execute it. No shell, file, arbitrary-fetch, deploy or payment tool exists. [Agent](src/agent.ts), [argument schemas](src/schema.ts).
- HMAC-bound approvals: exact action/arguments and frozen reviewed evidence/rationale, approving session, expiry, atomic one-use claim, kill-switch precedence and transaction rollback. Current failing evidence is required at approval and execution. The agent suggests acknowledgement only; the dispatcher retains a bounded internal manual-pause primitive, with no HTTP/UI proposal-creation path. [Policy tests, including competing processes](test/policy.test.ts).
- Read-only role enforcement, HttpOnly/SameSite sessions, same-origin JSON mutations, loopback Host checks, request limits and strict CSP. [API tests](test/api.test.ts).
- Verified local backup/restore, strict compilation, deterministic evaluation and CI definition. [Recovery test](test/recovery.test.ts), [CI](.github/workflows/checks.yml).

## Configure real checks

Copy `config/example.json` to a new local configuration and replace the reserved `.example` hosts with endpoints you own or are authorized to monitor. Configuration supports `id`, `name`, `kind` (`http`/`tls`), `target`, and `intervalMs` (10 seconds to one day). HTTP requires 2xx; TLS warns at 14 days. Transport timeout is five seconds, DNS lookup budget two seconds. HTTP response bodies are discarded; redirects are not followed.

```bash
SENTINEL_CONFIG=./config/local.json npm start
```

Switch the UI to **Configured checks**. Definitions reconcile at startup: missing definitions are disabled; a target change supersedes its previous active incident and starts a new revision. Both opening failures belong to their episode, and historical detail retains the original target. Configuration changes never imply recovery. No config file means no configured endpoint is enabled. There is no arbitrary URL input in the agent or browser. Example configuration is documentation, not a live target list.

## Evidence and migration

Approval requires a verified, current failing check within an interval-relative window: at the default one-minute interval, ten minutes for acknowledgement. Unknown, stale and future-dated evidence is refused. The frozen snapshot must also remain fresh; a newly created proposal does not make old observations current. [Full evidence policy](docs/EVIDENCE-POLICY.md).

Existing Sentinel v1 databases migrate conservatively to v2 when opened: legacy records retain their contents with ambiguous provenance, old unexecuted proposals are invalidated, and new checks establish verified episodes. The release pass did not open or reset existing ignored local databases. Back up an existing Sentinel database to a new path before first starting upgraded code. Never point Sentinel at a JARVIS/Growth Engine database.

## Verify

```bash
npm test
npm run evaluate
npm run browser
```

Browser verification needs installed Chromium. Set `SENTINEL_BROWSER=/path/to/chrome`, or use an existing Playwright Chromium cache. CI's browser-install step runs only on its runner. It is not invoked during ordinary `npm ci`.

Measured local results: **64 backend tests**, **24 deterministic evaluation scenarios**, and **64 browser assertions**. See the [verification ledger](docs/VERIFICATION.md) and machine-readable [evaluation](evidence/evaluation.json) / [browser](evidence/browser.json) results. These synthetic checks are not real-world accuracy, uptime, security certification, or model-performance measurements.

The private [GitHub repository](https://github.com/afnanadil2007-design/sentinel) exists. The first hosted run at `e9c1988` failed its browser focus check; `dd3c848` fixed a refresh timing race in the test harness, and [run 39582754932 passed](https://github.com/afnanadil2007-design/sentinel/actions/runs/39582754932). The subsequent closeout adds three API regressions; see [current verification provenance](evidence/closeout.json) for local results. Hosted results for each pushed revision are available in Actions.

## Backup and restore

```bash
npm run backup -- data/sentinel.db data/backups/review.db
# Stop Sentinel, then restore to a NEW path:
npm run restore -- data/backups/review.db data/restored.db
SENTINEL_DB=./data/restored.db npm start
```

The online backup API includes committed WAL state. A checksum manifest accompanies it. Restore verifies checksum, SQLite integrity and schema, and refuses an existing target or WAL/SHM files. Backups contain local signing material and observations: protect them like the database; do not commit them. [Operations guide](docs/OPERATIONS.md).

## Inspect the work

[Architecture and decisions](docs/ARCHITECTURE.md) · [Threat model](docs/SECURITY.md) · [Evaluation method](docs/EVALUATION.md) · [Design rationale](DESIGN.md) · [Three visual studies](docs/design/directions.html) · [Demo walkthrough](docs/DEMO.md) · [Source extraction / attribution](docs/ATTRIBUTION.md) · [Research](docs/RESEARCH.md) · [Known limits](docs/LIMITATIONS.md)

[Figma: editable direction board and implementation snapshot](https://www.figma.com/design/2qIyGXNKFkgz113tqj55ZJ). The repository is the implementation authority; the board is a dated design artifact.

Built with AI pair-programming (Codex). Source architecture and roadmap originated in the owner's JARVIS/Growth Engine work; implementation, tests, research and review assistance are documented rather than represented as unaided work. No production or real-model results are claimed.
