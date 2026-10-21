# Evaluation method and results

Dataset: [`evaluation/scenarios.json`](../evaluation/scenarios.json). Runner: `npm run evaluate`. Results: [`evidence/evaluation.json`](../evidence/evaluation.json).

This is a small deterministic regression evaluation. Every case has explicit synthetic inputs and an expected state/refusal/token set. Refusals specify the exact Fault class, HTTP status and message; a different Fault, unexpected exception, missing tool/action name, malformed fixture or allowed call fails. Each scenario runs against a new in-memory SQLite database. There is no network, LLM, production incident or learned classifier in the experiment. Cases were authored with the implementation and are not an independent held-out benchmark.

| Group | Cases | What is measured |
|---|---:|---|
| Detection/lifecycle | 8 | Final state after healthy, single/persistent/intermittent failures, unknown observations and recovery sequences. |
| Unknown-tool refusal | 4 | Shell, file, arbitrary-fetch and instruction-shaped invented tool names are refused. |
| Invalid-action refusal | 4 | Extra keys, unbounded/string pause durations and empty acknowledgement notes are refused. |
| Numeric grounding | 8 | Supported exact tokens, fabricated numbers, substring collisions, zero/one/year handling, comma normalization and unsupported percentages. |

Recorded run: **24 passed, 0 failed**, grouped **8/8, 4/4, 4/4, 8/8**. Inspect individual actual values in the JSON; rerun rather than taking the table on trust.

Interpretation: the tested deterministic mechanisms match these fixtures. The result is not a general accuracy estimate, security score, uptime statistic, proof of semantic grounding or a fabricated-number rate for an LLM. Counts reflect scenarios, not the number of underlying assertions. The backend suite separately exercises authorization, expiry, replay, races, transaction rollback, transport and restoration; its cases are not added to this denominator.

Limits: numerical token presence does not bind a number to the correct entity/unit, detect every signed/locale format, or verify arbitrary prose. False-negation detection is intentionally narrow. Pattern refusal is not an LLM red-team experiment. No guardrails-off/on model comparison exists. A next benchmark should use independently authored seeded states, reference answers derived from SQL, recorded model/version/settings, explicit refusal metrics and separate held-out injection cases.

Runner regressions reproduce the previous false pass in `evidence/evaluation-before.txt` and the missing-tool fixture defect in `evidence/evaluation-fixture-before.txt`. `test/evaluation.test.ts` verifies both failures are rejected, including unexpected TypeError and wrong status/reason. Refusal credit is never awarded just because something threw.
