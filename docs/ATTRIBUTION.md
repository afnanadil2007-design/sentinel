# Attribution

Sentinel started from ideas in two earlier private projects by the same author, JARVIS and Growth Engine. It has its own schema and code, and neither project is needed to build or run it. No customer record, database, log, credential or key from them was imported. The only copied files are the fonts and the TLS test fixtures listed below.

AI coding assistants were used during development. The running service contains no language model.

## What was reused

| Earlier source | How it was used | Where it is now |
|---|---|---|
| JARVIS CronGuard | Ideas reshaped | Durable schedule and overdue detection |
| JARVIS StatusLite | Ideas reshaped | HTTP observations and incident recovery in `src/network.ts` and `src/lifecycle.ts` |
| JARVIS CertSentry | Ideas reshaped | TLS expiry, with trust reported separately |
| JARVIS safe-fetch | Algorithm reshaped | Public-address classification and connection pinning in `src/network.ts` |
| JARVIS control plane | Ideas reshaped | WAL settings, immediate transactions, leases, roles, HMAC approvals and kill-switch precedence. Exact argument binding and atomic one-use consumption are new here |
| JARVIS agent | Mechanisms reshaped | Fixed tool boundary and fenced evidence, with a deterministic engine in place of a model |
| Growth Engine text checks | Pure functions reshaped | Number normalization and similarity checks in `src/verification.ts` |
| JARVIS backup and deployment scripts | Ideas reshaped | Backup, restore and local verification commands |
| JARVIS web fonts | Copied | IBM Plex Sans, Serif and Mono in `web/fonts/` |
| JARVIS TLS fixtures | Copied | `test/fixtures/tls/`. The one private key there is a public test key and protects nothing |

## Licences

The IBM Plex fonts are under the SIL Open Font License 1.1, included as [`web/fonts/OFL.txt`](../web/fonts/OFL.txt). Development packages keep their own licences. Sentinel has no runtime dependencies.

No licence has been chosen for Sentinel's own code yet, so the default copyright rules apply to it.
