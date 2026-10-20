# Sentinel implementation research

Reviewed 20 October 2026 using the explicitly selected Research and Exa skills. Exa search and page fetch both authenticated successfully. Eight targeted searches requested 40 result slots (`sources_reviewed: 40` under the Exa skill's counting convention); primary documentation was fetched from SQLite, Node.js, OWASP and W3C. Search results were filtered to these source owners. No GitHub connector or direct GitHub request, Azure VM, credentials, `.env` files or existing databases were accessed. This note records design guidance; it does not establish that the implementation passes it.

## Atomic approval consumption

SQLite serializes writes and permits one writer at a time. `BEGIN IMMEDIATE` obtains the write transaction before a read/modify sequence, and can fail with `SQLITE_BUSY`; handle that as contention, never successful authorization. A conditional `UPDATE` changes only matching rows, and `RETURNING` reports rows actually changed. These properties support an atomic approval claim. [Transactions](https://sqlite.org/lang_transaction.html), [UPDATE](https://sqlite.org/lang_update.html), [RETURNING](https://sqlite.org/lang_returning.html).

Recommended application design (inference from those guarantees): validate the authenticated operator and HMAC, then run one short transaction that conditionally consumes the matching approval, inserts its audit entry and queues the authorized job. Match the decision ID, scope, action and canonical argument digest, as well as unused state and expiry. Bind `now` once as a numeric UTC timestamp; equality at expiry must fail. Require exactly one returned row. Reject zero rows. Commit before performing network work; roll back on any database failure. Keep transactions synchronous and free of `await`.

Illustrative SQL shape, not a migration to copy blindly:

```sql
UPDATE approvals
SET consumed_at = :now
WHERE token_hash = :token_hash
  AND decision_id = :decision_id
  AND action = :action
  AND arguments_hash = :arguments_hash
  AND consumed_at IS NULL
  AND expires_at > :now
RETURNING decision_id;
```

Token consumption is not exactly-once external execution: a worker can crash after an external effect and before recording completion. Give the queued action a durable idempotency key and use provider idempotency when available; otherwise preserve an explicit uncertain outcome rather than automatically repeating it. This is an architectural consequence, not a SQLite promise. Test concurrent claims using separate connections, exact expiry, scope/argument substitution, transaction failure and replay.

## Node 22 SQLite, WAL and backup

`DatabaseSync` was added in Node 22.5; its operations are synchronous. The constructor's busy `timeout` option and `sqlite.backup()` arrived in 22.16. Node 22.13 removed the experimental flag requirement, while the API remains in active development. A project using these APIs needs a pinned version supporting them, rather than a bare `>=22.5` requirement. [Node 22 SQLite documentation](https://nodejs.org/docs/latest-v22.x/api/sqlite.html).

WAL allows readers and a writer to proceed concurrently, but still allows one writer. It requires the participating processes to share the same host; do not put this database on a network filesystem. Committed state can reside in the `-wal` file, so copying only the main file from a running application is not a reliable backup design. [SQLite WAL](https://sqlite.org/wal.html).

Use the online backup API into a new destination, then verify that backup independently with synthetic restore tests. Node documents that the API overwrites an existing destination; same-connection mutations are reflected during copying, whereas changes from other connections can restart the backup. Bound backup duration and use unique filenames. [Node backup](https://nodejs.org/docs/latest-v22.x/api/sqlite.html#sqlitebackupsourceDb-destination-options).

Runtime check before production: SQLite documents a rare WAL-reset corruption race affecting multiple connections writing/checkpointing simultaneously. It is fixed in 3.51.3 and later, with backports in 3.44.6 and 3.50.7. Verify the SQLite actually bundled into the chosen Node binary using `process.versions.sqlite`; do not infer it from the Node major version. No existing database need be opened for that check. [Official WAL-reset advisory](https://sqlite.org/wal.html#walresetbug).

## Public HTTP and TLS checks

OWASP distinguishes known-destination allowlisting from applications that must contact arbitrary external destinations. A monitoring product needs the latter policy explicitly. Validate parsed schemes, ports, credentials and host syntax; resolve and classify all returned IPv4/IPv6 addresses. Block loopback, private, link-local, metadata and other non-public destinations. Disable automatic redirects, or reapply the complete validation and resolution policy at every hop. [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

Recommended Node implementation: retain the original hostname for HTTP Host, SNI and certificate identity; supply a custom `lookup` that returns only the validated address for that request. Resolving for validation and then allowing the transport to resolve again leaves a rebinding window. Avoid unreviewed shared socket reuse across validation boundaries; limit redirects, response bytes and total time, and destroy timed-out requests. Node exposes custom lookup in HTTP and TLS. Raw `tls.connect()` does not enable SNI automatically: set `servername` for DNS names. Preserve CA and hostname verification; a certificate-inspection mode that deliberately captures invalid certificates must report authorization failure separately from expiry data. [Node HTTP request](https://nodejs.org/docs/latest-v22.x/api/http.html#httprequestoptions-callback), [Node TLS connection and identity](https://nodejs.org/docs/latest-v22.x/api/tls.html#tlsconnectoptions-callback).

Test with injected DNS/transport and local synthetic TLS fixtures: mixed public/private answers, DNS changes between validation and connect, redirect to private IP, mapped IPv6, invalid certificate, hostname mismatch and oversized/slow response. Never weaken production destination checks simply to make localhost tests pass.

## Accessible approval review

Prefer native `<dialog>` opened with `showModal()`: the browser provides modal focus containment, inert background, Escape dismissal and focus restoration. Give the dialog a visible accessible title. Move initial focus to Cancel for hard-to-reverse actions; for lengthy structured evidence, focus the heading and let users navigate the evidence rather than flattening it into one `aria-describedby` announcement. Provide a visible cancel/close button. [W3C native dialog technique](https://www.w3.org/WAI/WCAG22/Techniques/html/H102), [W3C modal pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).

Product recommendation: show the exact target, arguments, policy reason and expiry before approving. UI disabling prevents accidental double activation, but server authorization must enforce expiry and single use. Verify keyboard opening, Tab/Shift+Tab containment, Escape cancellation, initial focus and focus return in Playwright. Include expired, already-used and in-progress outcomes with text, not color alone.
