# Threat model

Scope: a single-machine, loopback-only demonstration with synthetic samples and optional owner-configured public HTTP/TLS targets. No production operations, model keys or source-repository data are used. This is not a production security certification.

| Threat | Boundary | Evidence / remaining limit |
|---|---|---|
| Unauthorized read or write | Protected API requires an unexpired HttpOnly session. Viewer sessions cannot propose, approve, execute or change controls. | `test/api.test.ts`. Demo role selection is not identity proof; any local person able to reach loopback can request an operator role. |
| CSRF / DNS rebinding into localhost | Mutations require matching Origin, JSON content type and an allowed loopback Host. Cookie is SameSite Strict. | Raw HTTP Host test, cross-origin and content-type tests. No wildcard CORS. Local privileged malware is outside scope. |
| Approval substitution/replay/race | HMAC over approval payload and canonical frozen proposal/action/arguments, rationale, uncertainty and full evidence-context digest; token hash stored, actor-bound, unused/unexpired conditional claim. | Exact-argument, tamper, expiry, cross-session, replay and four-process tests. Kill switch checked in the same short write transaction. |
| Wrong-episode/old-target evidence | Explicit revision, episode ownership and opening trigger IDs; historical original monitor snapshot. Every cited observation is validated against its stored record. | Reconfiguration/recovery/historical API tests; delayed old probe and schedule/lease regression. Legacy v1 links remain ambiguous instead of guessed. |
| Stale or unknown evidence | Both frozen and current episode latest observations must be current, verified and failing at approval and execution; interval-relative capped policy, no stale override. | Boundary, 24-hour, unknown, context mutation and internal pause tests; browser disables Review and provides recovery. Backend time is authoritative. |
| Partial execution | All supported effects are DB updates committed with token consumption and audit. | Injected dispatcher failure rolls back claim and state. External-effect exactly-once semantics are not claimed. |
| Prompt injection/tool invention | Fixed registry, exact allowed keys/types/bounds; evidence fencing; no shell/file/arbitrary-fetch/execute tool. | Registry and malicious-observation tests; refusal scenarios. No actual LLM is present, so no model prompt-injection success rate exists. |
| SSRF / DNS rebinding / metadata access | Public-only address classification over every DNS answer; checked addresses pinned to transport; no redirects, credentials in URL or non-HTTP schemes. | IPv4/mapped IPv6/mixed DNS/private target tests; localhost fixtures call low-level pinned transport directly, without weakening runtime validation. |
| TLS misrepresentation | Original DNS name/SNI retained; CA authorization and hostname check reported independently from expiry. | Valid, expired, self-signed and hostname-mismatch fixtures. TLS inspection collects invalid certificates deliberately; it never labels them trusted. |
| XSS / sensitive-data leakage | Escaped text, no remote scripts/assets, strict CSP, explicit static asset allowlist, no environment/config introspection endpoint. | Browser contrast/error checks; API static-path tests. Observation errors omit stack traces. User-configured targets remain visible to local viewers. |
| Exhaustion | At most 20 configured monitors, four claims per tick, bounded DNS and connection timeouts, response bodies discarded, 16 KB JSON limit and request-rate limit. | Timeout/oversize tests. Historical data retention and disk quota enforcement are not implemented. |
| Audit alteration | Append-only UPDATE/DELETE triggers; actions and audit commit together. | Trigger refusal tests. A database administrator can remove triggers; this is not an externally notarized or tamper-evident log. |
| Backup disclosure | Database/backup files mode 0600; data directories mode 0700; new restore targets only; checksummed backup. | Recovery test. Signing material is local database state, not encrypted at rest. Protect the machine and backups. |

The kill switch is a gate against future actions, not cancellation of a committed action. It never stops monitoring. The pure verification module does not have access to the database, network, configuration, credentials or an unbuilt Kosh checkout.

Before public/shared deployment: replace demo role provisioning with real operator authentication; terminate HTTPS; add session/CSRF defense appropriate to the deployment; verify SSRF rules against the intended network; add disk/retention limits, observability and operational recovery tests; perform independent security review. No public deployment was attempted.

The browser sends the context digest it reviewed; the server refuses substitutions
before issuing a token. Recovery/removal/supersession atomically invalidates pending
and approved proposals with visible reasons. A target change is never called a
service recovery. Acknowledgement does not automatically propose pausing a monitor.
See [EVIDENCE-POLICY.md](EVIDENCE-POLICY.md) for exact digest fields and age limits.

Release hygiene uses tracked HEAD only and byte-verifies ZIP entries against Git.
A local reachable-history pattern scan reports paths/rules without printing secret
values; it is not a universal secret-absence proof. The only allowed private key is
`test/fixtures/tls/leaf.key`, a deliberately public local fixture documented beside
it. Local DB signing material, databases/WAL, `.env`, `.git`, dependencies and build
output are excluded. The previously reported unsafe review ZIP is not safe to
publish and was not reused. The historical local release pass made no external
writes; subsequent private GitHub publication and CI are recorded in VERIFICATION.md.
