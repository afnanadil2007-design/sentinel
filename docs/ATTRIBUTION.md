# Source extraction and attribution

Source snapshots inspected locally, with original histories preserved:

- `../jarvis`: local HEAD `3c4730d`, branch `production`, one commit ahead of cached `origin/production`. Existing untracked `&1`, `.claude/settings.json`, `.npmrc.backup` were left intact.
- `../growth-engine`: local HEAD `685f733`, branch `main`. Existing modified CleanText `qa.json`/`social.yaml` and untracked founder manual were left intact.
- Owner-provided `JARVIS → Portfolio Audit & Roadmap.pdf`, page 17 mapping step, read with the PDF skill in the preceding task; revised local dependency map and current source used as evidence rather than accepting report claims.

Neither source repo is a runtime dependency. No source `.env`, existing SQLite database, customer record, log, checkout key, model key, build artifact or archive was imported. Source READMEs/docs describe historical systems and measurements, not Sentinel results.

## Reuse map

| Source | Decision | Sentinel destination / rationale |
|---|---|---|
| `jarvis/businesses/cronguard/index.mjs` and `businesses/runtime.mjs` | RESHAPE concepts | Durable schedule, overdue sample, state persistence. Live heartbeat ingestion deferred. No plan/entitlement/onboarding code copied. |
| `jarvis/businesses/statuslite/index.mjs` | RESHAPE concepts | HTTP observation, incident/recovery semantics in `src/network.ts`, `lifecycle.ts`. Public status-page publishing deferred. |
| `jarvis/businesses/certsentry/index.mjs` | RESHAPE concepts | TLS expiry plus separate trust reporting. DNS-change and RDAP/domain registration features excluded. |
| `jarvis/packages/shared/safe-fetch.mjs` | RESHAPE algorithm | Public-address classification (including mapped IPv6), validation/pinning discipline in `src/network.ts`; redirects refused and HTTP body discarded. Typed implementation, no dependency on source config. |
| `jarvis/packages/control-plane/{store,migrations,jobs}.mjs` | RESHAPE concepts | WAL/busy timeout, immediate transactions, migration serialization, durable next-due/leases. A narrow new schema replaces source commerce/growth tables; no generic queue/DLQ copied. |
| `jarvis/packages/control-plane/{auth,policy,controls}.mjs` | RESHAPE concepts | Roles/scopes, HMAC approvals, kill-switch precedence. Exact argument binding and atomic conditional consumption are explicit improvements. Demo sessions are not production authentication. |
| `jarvis/packages/jarvis/agent.mjs` | RESHAPE mechanisms | Fixed tool boundary, untrusted evidence fencing, independent factual/verification logic. Deterministic agent rather than imported commercial reasoning loop. |
| `jarvis/packages/jarvis/tools.mjs` | CUT original; reuse operational intent | Current file imports finance and belongs to a different assistant registry. One Sentinel registry replaces the two incompatible source result shapes. |
| `jarvis/packages/jarvis/model-router.mjs` | PARK | No real provider calls, learned routing, local model download or cost claims in this slice. |
| `growth-engine/scripts/qa/text.mjs`, `qa/gates.mjs` | RESHAPE pure functions | Numeric normalization, exact token membership, generic patterns and shingle/Jaccard concepts in `src/verification.ts`. No YAML, KB, attribution, social/SEO or publishing dependencies. |
| `jarvis/scripts/{backup,restore,preflight,soak,verify-deployment}.mjs` | RESHAPE operational ideas | New native backup/restore and meaningful local verification; ledger readiness and historical soak results excluded. |
| `jarvis/web/fonts/*` | KEEP selected assets | IBM Plex Sans, Serif and Mono renamed in `web/fonts/`; original `OFL.txt` copied. No remote font requests or invented asset provenance. |
| `jarvis/tests/fixtures/tls/*` | KEEP selected synthetic fixtures | Test root certificate, leaf public test key, valid/expired/self-signed certificates and original README. README states they protect nothing and are public fixtures. No CA private key is copied. |

The portable verifier starts inside Sentinel and takes explicit values. It imports no filesystem, network, store, router or configuration and does not depend on Kosh. A future consumer can reuse a versioned package/source snapshot with shared contract tests; a sibling checkout is not required.

## Deliberate exclusions

Payments/Dodo/finance/ledger, storefronts/legal/signup/onboarding, growth/opportunities/experiments/portfolio scoring/voice, the other seven businesses, marketing collectors/Buffer/IndexNow/Remotion/KB and original dated report sprawl. Repair/renderer/CDP and learned autonomy remain parked. Resource governor, Azure cost operations, Terraform/deployment and production observability require their own measured later scope.

## Extraction order used

Pure contracts/schema → fresh selected persistence → atomic approvals/controls → monitoring lifecycle/network/scheduler → deterministic evidence tools → incident frontend → operations/CI/evaluation → one bundled evidence-driven correction phase → final verification. This is a scoped implementation, not a mechanical copy-and-prune of the commercial application.

Fonts retain their SIL Open Font License. This private project does not invent an open-source license for the owner's original repositories. Development packages retain their own upstream licenses.
