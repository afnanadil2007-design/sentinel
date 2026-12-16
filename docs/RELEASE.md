# Private repository handoff

[afnanadil2007-design/sentinel](https://github.com/afnanadil2007-design/sentinel)
already exists as a private repository. Use its existing `origin/main`; do not
repeat repository creation or change visibility as part of this handoff.

The first hosted run at `e9c1988` failed the browser focus check after backend and
evaluation passed. `dd3c848` fixed a refresh timing race in the browser harness;
[run 39582754932 passed](https://github.com/afnanadil2007-design/sentinel/actions/runs/39582754932).
See [VERIFICATION.md](VERIFICATION.md) and [closeout.json](../evidence/closeout.json)
for historical and current local results. Inspect Actions for the exact final
pushed revision before exporting it.

The project provides HTTP and TLS monitoring, authenticated heartbeats, a Telegram
outbox, incident evidence and one-use human approval for acknowledgement, with local
sample mode and a cloud mode with real sign-in. It uses deterministic proposals and
has been deployed to one Azure VM. No real Telegram delivery, LLM performance or
real-world uptime result is claimed; see [DEPLOYMENT.md](DEPLOYMENT.md) and [LIMITATIONS.md](LIMITATIONS.md).
AI assistance in development is disclosed in [ATTRIBUTION.md](ATTRIBUTION.md).

After committing reviewed changes, pushing normally to the existing private
`origin/main`, and confirming its hosted checks pass, run:

```bash
python3 scripts/release.py --archive
```

The tree must be clean. The procedure scans reachable tracked history, exports
tracked HEAD, and compares every ZIP name and byte against Git. The adjacent
manifest records the exact revision, file count, size and SHA-256. Archives and
manifests stay ignored; their revision and checksum are recorded outside the committed tree.
Keep `sentinel-e9c1988cdd7f.zip` and its manifest accurately labeled as historical.

The export excludes Git history, dependencies, build output, databases and local
signing material. The documented public TLS fixture key is included deliberately.
Credential-pattern scanning is bounded, not proof of universal secret absence.
The earlier unsafe review ZIP must not be published.

Before removing the checkout, back up wanted local databases separately using the
operations guide, and preserve selected ignored verification/design evidence and
Git history. These are absent from the tracked-source ZIP. Never upload databases,
signing material, credentials or private raw logs with the source export. For a
repeatable local demo, choose a new `SENTINEL_DB` path; samples in old databases age
out and are not refreshed on restart.
