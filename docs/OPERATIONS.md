# Local operations

Tested environment: Node 22.23.2, npm 10.9.8 (the actual version is recorded in the verification ledger), SQLite 3.51.3 and installed Chromium. Use `.nvmrc`; bare shell Node 20 cannot run this application. Default listener is 127.0.0.1:4317 only. `SENTINEL_PORT` may choose another unprivileged port. `SENTINEL_DB` chooses a local path; never point it at a source JARVIS database. No `.env` loader exists.

Scheduling persists next-due time and a 30-second lease. A process that crashes mid-probe may repeat the read after its lease expires; read-only check exactly-once execution is not claimed. Active incidents are deduplicated by a partial unique index. Two failures confirm an incident; two healthy observations resolve it. Pauses expire by server time. A clean SIGTERM/SIGINT stops new ticks, drains requests/checks and closes SQLite. There is no Azure worker, generic shell job, automatic deployment or cloud billing collector.

Backup while running:

```bash
npm run backup -- data/sentinel.db data/backups/snapshot.db
```

Use a new output path. Native SQLite backup handles committed WAL state; copying only the main live database file does not. Check the paired JSON checksum manifest. Restore only after stopping the application:

```bash
npm run restore -- data/backups/snapshot.db data/restored.db
SENTINEL_DB=./data/restored.db npm start
```

Restore refuses existing targets or WAL/SHM companions, verifies checksum, SQLite integrity and supported schema, and copies to the new destination. Do not delete a current database to satisfy that guard. The recovery test uses only generated synthetic databases. Snapshots include local signing material, so secure them and keep them out of Git. Sessions are in memory and end on restart; actor-bound approvals issued to those sessions must be revoked and reassembled after an HTTP-session restart. Core policy token verification itself survives store restart, as tested.

Disk budget: no runtime npm dependencies, model downloads, Docker images, generated video or marketing media. The development dependency tree was about 41 MB. Runtime database/audit/observation growth is currently unbounded; limit long-running experiments and add retention/quota monitoring before unattended use. Never clean up the user's unrelated caches or source artifacts automatically.

CI is defined for compilation/backend tests, evaluation and a fresh synthetic browser journey. The workflow may download Chromium on its own runner; local installs use Playwright Core without a browser postinstall. The remote workflow has not been triggered in this pass.
