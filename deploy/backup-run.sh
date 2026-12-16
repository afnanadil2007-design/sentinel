#!/usr/bin/env bash
# One online backup of the live database, then prune old hourly backups. Run by sentinel-backup.service.
# Uses the SQLite backup API through build/scripts/backup.js: a plain `cp` of a WAL database can be inconsistent.
set -euo pipefail
umask 077
DB="${SENTINEL_DB:?SENTINEL_DB must be set}"
DEST="${SENTINEL_BACKUP_DIR:-/var/backups/sentinel}"
KEEP="${SENTINEL_BACKUP_KEEP:-72}"
NODE="${SENTINEL_NODE:-/opt/node/bin/node}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "$DB" ] || { echo "No database at $DB yet; nothing to back up." >&2; exit 0; }
mkdir -p "$DEST"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
target="$DEST/hourly-$stamp.db"
"$NODE" "$HERE/build/scripts/backup.js" "$DB" "$target"
# An exit code is not a backup. Check for the files before pruning older ones or reporting success.
[ -s "$target" ] && [ -f "$target.json" ] || { echo "No backup was written at $target. Nothing was pruned or reported." >&2; exit 1; }
# Keep the newest $KEEP hourly backups. Only files named hourly-*.db and their .json manifests in $DEST are ever removed.
# Pre-deploy backups (pre-*) and anything else are never touched.
i=0
while IFS= read -r f; do
  i=$((i + 1))
  if [ "$i" -gt "$KEEP" ]; then rm -f -- "$f" "$f.json"; fi
done < <(find "$DEST" -maxdepth 1 -type f -name 'hourly-*.db' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
# If an optional heartbeat is configured, report success only after the backup really exists.
if [ -n "${SENTINEL_HEARTBEAT_URL:-}" ] && [ -n "${SENTINEL_HEARTBEAT_TOKEN_FILE:-}" ] && [ -r "$SENTINEL_HEARTBEAT_TOKEN_FILE" ]; then
  token="$(cat "$SENTINEL_HEARTBEAT_TOKEN_FILE")"
  case "$token" in shb_*[!A-Za-z0-9_-]*|'') echo "Heartbeat token file does not hold a heartbeat token; skipping the ping." >&2; token="";; shb_*) ;; *) echo "Heartbeat token file does not hold a heartbeat token; skipping the ping." >&2; token="";; esac
  # The header travels as a curl config on stdin (printf is a builtin), so the token is never in a process's arguments.
  if [ -n "$token" ]; then
    printf 'header = "Authorization: Bearer %s"\n' "$token" | curl -fsS -m 10 -X POST -K - \
      -H 'Content-Type: application/json' -d "{\"runId\":\"backup-$stamp\"}" "$SENTINEL_HEARTBEAT_URL" >/dev/null \
      || echo "The backup succeeded but its heartbeat could not be delivered. Sentinel will raise the missed-signal incident." >&2
  fi
fi
echo "Backup written: $target"
