# Verification ledger

## Current closeout — 25 October 2026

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
`/home/afnan/.nvm/versions/node/v22.23.2/bin` on PATH. Actual Node was **22.23.2**,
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
