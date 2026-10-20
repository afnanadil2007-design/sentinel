# Verification ledger

Date: 20 October 2026, Asia/Kolkata. Assertions below refer to commands actually executed locally; no remote CI/deployment or model run is implied.

## Preflight

- Original working directory: `/home/afnan/Downloads/Growth+Jarvis`.
- Initial disk: approximately 640 MB available on a 66 GB filesystem. Development tree about 41 MB; no browser/model/Docker download was needed.
- Shell initially Node 20.20.2/npm 10.8.2. Used existing `/home/afnan/.nvm/versions/node/v22.23.2/bin` on PATH: Node 22.23.2, npm 10.9.8, SQLite 3.51.3. Python 3.12.3, Git 2.43.0. Chromium 151.0.7922.34 already cached.
- Source Git statuses recorded in `ATTRIBUTION.md` and rechecked unchanged. No source installs/builds/tests were run because their entry points load ambient configuration and include external/commercial behavior.
- No old `.env` values, databases, logs or credentials were read/copied. Only the newly generated synthetic databases were used for implementation tests.

## Commands and actual outcomes

Commands used the existing Node 22 PATH, from `sentinel/`:

| Command | Outcome | Evidence |
|---|---|---|
| `npm install --ignore-scripts --no-audit --no-fund --prefer-offline` | 4 development packages installed; no runtime packages, no browser postinstall | `package-lock.json`; no model/Docker installation |
| `npm run build` | Strict TypeScript compilation passed | `tsconfig.json`; final applicable test run also rebuilds |
| Initial backend suite | 26/28 passed | `evidence/initial-tests.txt`; scheduler starvation plus a fetch Host-header test-harness issue |
| `npm test` after corrections | 34/34 passed | `evidence/tests.txt` |
| `npm run evaluate` | 24/24 synthetic scenarios passed | `evidence/evaluation-run.txt`, `evaluation.json` |
| `npm run browser` | 37 assertions passed; no unexpected browser errors | `evidence/browser-run.txt`, `browser.json`, screenshots |
| Four-process approval claim | One winner, one committed action/audit | `test/policy.test.ts` within the 34-test suite |
| Native backup/restore | Passed; corruption and overwrite refused | `test/recovery.test.ts` within the same suite |
| Static source inventory | No implementation file exceeds 400 lines | Final local check; component styles split for readability |

`node:sqlite` emits its experimental-feature warning on the pinned runtime. That warning is recorded, not suppressed or misrepresented as a failure.

The browser harness required two evidence-driven corrections while being completed: explicit focus wrapping in the dialog, and waiting for the asynchronous refresh before asserting stale UI. The latter was a harness timing defect, not evidence that stale data was treated as healthy. All browser results above refer to the completed final journey.

## Real tool usage

| Capability | Actual use / availability |
|---|---|
| frontend-design | Read and applied to direction studies, tokens and implementation. |
| Impeccable | Context/seed/hook-status CLI, isolated critique A/B, initial detector. Default hook reports enabled; full edit interception not asserted. |
| Playwright | MCP navigation checked; isolated installed Playwright Core drove the complete browser journey and screenshots. No local browser download. |
| Chrome DevTools | Fresh-tab attempt failed because its profile was already running. Not claimed as successful analysis. |
| Figma | Authenticated; created editable native direction board, screenshot-inspected it, and captured a synthetic-only implementation snapshot. |
| Research / Exa | Research skill's required background agent wrote primary-source findings; Exa search/fetch authenticated. See `RESEARCH.md`. |
| GitHub | Authentication/login lookup succeeded. Repository history inspected locally; no remote repository writes, PRs, pushes or deployments. |
| Mobbin | Attempted; paid-plan restriction. Replaced with local product-specific visual studies. |
| Product Design | Optional workflow not invoked. No claim of external UX reference research beyond the tools documented above. |

No voice, video, slide, image-generation, payment, Lovable or production-infrastructure tools were used. Fonts came from the existing OFL assets.

## Clean checkout

A separate local clone of implementation revision `a5b0249c435d5d00c778cabb0fb7212b0ddb50ac` completed an independent **offline** lockfile install (`npm ci --offline --ignore-scripts --no-audit --no-fund`), then passed **34 backend tests**, **24 evaluation scenarios** and **37 browser assertions**. No node_modules symlink or adjacent source checkout was used. All four commands returned exit code 0. The temporary clone and its dependency tree were removed after verification.

Machine record: [`evidence/clean-checkout.json`](../evidence/clean-checkout.json). Command output: `clean-offline-install.txt`, `clean-tests.txt`, `clean-evaluate.txt`, `clean-browser.txt` in `evidence/`. This ledger-only closing commit does not change the tested implementation.

Final code review also added regression assertions for legitimate public `192.0.66.x` targets and malformed non-ASCII approval signatures, retaining the 34-test count. The final clean clone includes those assertions. The local source file-size check covered 41 source/test/UI files; all were below 400 lines. Local documentation links resolved. Around 368 MB remained after the clean-checkout run; no unrelated user cache or data was removed.

The original repositories retain their initial Git statuses. Sentinel has fresh local history and no configured remote. The review server runs only on loopback at port 4317. Its first development sample snapshot was preserved under ignored `data/`; a new synthetic snapshot was seeded for review. No production dataset was reset.

## Limits of verification

Only Chromium was exercised. Widths are emulated; 200% is CSS zoom/reflow, not physical browser-chrome zoom. Computed text contrast covers the selected rendered incident view. No production endpoint, Azure VM, real LLM or multi-model benchmark was contacted. No soak/load, real uptime, live heartbeat ingestion, public status-page, cloud-budget or production-deployment claim exists. CI was authored but not executed on GitHub.
