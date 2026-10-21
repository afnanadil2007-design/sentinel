# Private repository handoff

Repository description:

> Local-first HTTP/TLS monitoring with incident evidence and atomic human approvals.

Sanitized release summary:

- Target revisions and incident episodes isolate observations, including both
  triggering failures, across reconfiguration and recovery.
- Frozen reviewed evidence, rationale and exact arguments are bound into one-use
  approvals; ownership and freshness are enforced again at execution.
- Recovery/removal/supersession invalidates outstanding responses. Legacy v1 data
  retains explicit ambiguity. Acknowledgement never auto-suggests suppressing checks.
- Deterministic evaluation refuses only the expected Fault/status/reason; broken
  fixtures fail. Readable evidence-first UI, mobile queue, keyboard review and
  effective-width reflow have regression coverage.
- Local verification: 61 backend tests, 24 deterministic scenarios and 64 browser
  checks. Exact revision and independent-checkout evidence: VERIFICATION.md.
- Loopback demo authentication only. No LLM, cloud deployment, production endpoint,
  hosted CI or real-world accuracy claim. The public TLS fixture key protects no
  service; local credentials/signing material and databases are excluded from export.

No PRIVATE GitHub push was explicitly authorized in this session. No repository
was created, no push occurred, and hosted CI was not inspected. Run this only when
ready to create the private repository (requires the `gh` CLI and its login):

```bash
cd /home/afnan/Downloads/Growth+Jarvis/sentinel
gh repo create afnanadil2007-design/sentinel --private --source=. --remote=origin --description "Local-first HTTP/TLS monitoring with incident evidence and atomic human approvals." --push
```

The command creates a **private** repository and pushes the local commits. It was
prepared but not executed. If that repository name already exists, inspect it
before setting a remote; do not change visibility or force-push.

Create a shareable local archive only with `python3 scripts/release.py --archive`
after the reviewed tree is clean. The adjacent manifest records its revision,
file count, SHA-256 and byte-verification result. This archive omits Git history,
node_modules, build output, databases and local signing material. It includes the
explicitly documented public TLS private test key. Pattern scanning is not a
universal guarantee. The earlier user-reported review ZIP must not be published.
