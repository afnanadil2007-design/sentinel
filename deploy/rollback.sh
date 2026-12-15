#!/usr/bin/env bash
# Return to the previous release recorded by the last install. Dry run unless --apply. Deletes nothing.
#   sudo deploy/rollback.sh [--apply] [--restore-db]
# --restore-db also restores the pre-deploy database backup. Use it when the new release changed the schema
# (the old code refuses a newer schema by design). The database in use is moved aside, not deleted.
set -euo pipefail
APPLY=0; RESTORE=0
for arg in "$@"; do case "$arg" in --apply) APPLY=1;; --restore-db) RESTORE=1;; -h|--help) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 0;; *) echo "Unknown option: $arg" >&2; exit 2;; esac; done
ROOT="${SENTINEL_DEPLOY_ROOT:-}"
SYSTEM=1; [ -n "$ROOT" ] && SYSTEM=0
APP="$ROOT/opt/sentinel"; ETC="$ROOT/etc/sentinel"; STATE="$ROOT/var/lib/sentinel"
NODE="${SENTINEL_NODE:-$ROOT/opt/node/bin/node}"
say() { printf '%s\n' "$*"; }
run() { if [ "$APPLY" = 1 ]; then "$@"; else say "  would run: $*"; fi; }
die() { say "ERROR: $*" >&2; exit 1; }
[ -f "$STATE/last-deploy.txt" ] || die "No record of a previous deploy at $STATE/last-deploy.txt."
PREVIOUS=""; CURRENT=""; BACKUP=""
while IFS='=' read -r key value; do case "$key" in PREVIOUS) PREVIOUS="$value";; CURRENT) CURRENT="$value";; BACKUP) BACKUP="$value";; esac; done < "$STATE/last-deploy.txt"
[ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ] || die "There is no previous release to return to (first install, or it was removed)."
say "current : $CURRENT"; say "previous: $PREVIOUS"
if [ "$RESTORE" = 1 ]; then
  [ -n "$BACKUP" ] && [ -f "$BACKUP" ] && [ -f "$BACKUP.json" ] || die "No pre-deploy backup is recorded for that deploy, so the database cannot be restored. ($BACKUP)"
  say "database: restore $BACKUP"
fi
[ "$SYSTEM" = 1 ] && [ "$APPLY" = 1 ] && [ "$(id -u)" != 0 ] && die "Run as root (use sudo)."
[ "$SYSTEM" = 1 ] && run systemctl stop sentinel.service
if [ "$RESTORE" = 1 ]; then
  aside="$STATE/rolled-back-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  run mkdir -m 0700 "$aside"
  for f in sentinel.db sentinel.db-wal sentinel.db-shm; do [ -e "$STATE/$f" ] && run mv -n -- "$STATE/$f" "$aside/$f"; done
  if [ "$SYSTEM" = 1 ]; then run runuser -u sentinel -- "$NODE" "$PREVIOUS/build/scripts/restore.js" "$BACKUP" "$STATE/sentinel.db"; else run "$NODE" "$PREVIOUS/build/scripts/restore.js" "$BACKUP" "$STATE/sentinel.db"; fi
  say "The database that was in use is kept in $aside."
fi
if [ "$APPLY" = 1 ]; then
  ln -sfn "$PREVIOUS" "$APP/current.new"; mv -T "$APP/current.new" "$APP/current"
  { printf 'PREVIOUS=%s\nCURRENT=%s\nBACKUP=%s\nAT=%s\n' "$CURRENT" "$PREVIOUS" "$BACKUP" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"; } > "$STATE/last-deploy.txt"
else say "  would point $APP/current at $PREVIOUS"; fi
if [ "$SYSTEM" = 1 ]; then
  run systemctl start sentinel.service
  if [ "$APPLY" = 1 ]; then
    set -a; . "$ETC/sentinel.env"; set +a
    ok=0
    for _ in $(seq 1 30); do curl -fsS -m 2 "http://127.0.0.1:${SENTINEL_PORT:-4317}/api/health" 2>/dev/null | grep -q '"ok":true' && { ok=1; break; }; sleep 1; done
    [ "$ok" = 1 ] && say "healthy after rollback" || { say "Still not healthy. journalctl -u sentinel -n 50 --no-pager"; exit 1; }
  fi
else say "Rehearsal inside $ROOT finished. systemd and health checks were skipped."; fi
