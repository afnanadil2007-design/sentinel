# Source archive

The repository is [afnanadil2007-design/sentinel](https://github.com/afnanadil2007-design/sentinel). To export the tracked source of a commit as a verified ZIP, start from a clean tree and run:

```bash
python3 scripts/release.py --archive
```

The script scans the reachable history for credential patterns, exports the tracked files at `HEAD`, and compares every name and byte in the ZIP with Git. A manifest beside the ZIP records the revision, file count, size and SHA-256. Both stay out of Git.

The export leaves out Git history, dependencies, build output, databases and signing material. It includes the public TLS test key on purpose. The credential scan is a bounded pattern check and cannot prove that no secret exists.

Databases are not part of the export. Back them up with the [operations guide](OPERATIONS.md#backups-and-restore). For a repeatable local demo, choose a new `SENTINEL_DB` path, because the samples in an old database age and are not refreshed on restart.

Test results by revision are in [VERIFICATION.md](VERIFICATION.md), and what has not been tested is in [LIMITATIONS.md](LIMITATIONS.md).
