#!/usr/bin/env bash
# Install or upgrade Sentinel on one Linux host from a release tarball made by deploy/package.sh.
# Safe by default: without --apply it only prints the plan. It never deletes a release, a database or a backup.
#   sudo deploy/install.sh [--apply] sentinel-<rev>.tar.gz      (the .sha256 file must sit next to the tarball)
# SENTINEL_DEPLOY_ROOT=/some/dir rehearses the file layout inside a directory and skips users, systemd and health checks.
set -euo pipefail
umask 022

APPLY=0; TARBALL=""
usage() { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; }
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1;;
    -h|--help) usage; exit 0;;
    -*) echo "Unknown option: $1" >&2; usage >&2; exit 2;;
    *) TARBALL="$1";;
  esac
  shift
done
[ -n "$TARBALL" ] || { usage >&2; exit 2; }

ROOT="${SENTINEL_DEPLOY_ROOT:-}"
SYSTEM=1; [ -n "$ROOT" ] && SYSTEM=0
APP="$ROOT/opt/sentinel"; ETC="$ROOT/etc/sentinel"; STATE="$ROOT/var/lib/sentinel"; BACKUPS="$ROOT/var/backups/sentinel"; UNITS="$ROOT/etc/systemd/system"
NODE="${SENTINEL_NODE:-$ROOT/opt/node/bin/node}"
USER_NAME=sentinel
say() { printf '%s\n' "$*"; }
run() { if [ "$APPLY" = 1 ]; then "$@"; else say "  would run: $*"; fi; }
step() { say ""; say "== $*"; }
die() { say "ERROR: $*" >&2; exit 1; }

step "Preflight"
[ -f "$TARBALL" ] || die "Tarball not found: $TARBALL"
[ -f "$TARBALL.sha256" ] || die "Checksum file not found: $TARBALL.sha256"
( cd "$(dirname "$TARBALL")" && sha256sum -c "$(basename "$TARBALL").sha256" >/dev/null ) || die "Checksum mismatch. Do not install this file."
# Read the listing once: piping tar into `head` would kill tar with SIGPIPE under pipefail.
listing="$(tar -tzf "$TARBALL")" || die "Cannot read the tarball."
NAME="$(printf '%s\n' "$listing" | sed -n '1p' | cut -d/ -f1)"
case "$NAME" in sentinel-*) ;; *) die "Unexpected release name: $NAME";; esac
bad="$(printf '%s\n' "$listing" | awk -v top="$NAME" -F/ '$0 ~ /^\// || $0 ~ /(^|\/)\.\.(\/|$)/ || $1 != top {print; exit}')"
[ -z "$bad" ] || die "Tarball contains an unsafe or unexpected path: $bad"
say "release: $NAME (checksum verified)"
if [ "$SYSTEM" = 1 ]; then
  [ "$(id -u)" = 0 ] || die "Run as root (use sudo)."
  [ "$(uname -s)" = Linux ] || die "Linux only."
  command -v systemctl >/dev/null || die "systemd is required."
fi
[ -x "$NODE" ] || die "Node.js not found at $NODE. Run deploy/install-node.sh first, or set SENTINEL_NODE."
major="$("$NODE" -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 22 ] || die "Node.js 22 or newer is required (found $("$NODE" --version))."
# Measure the nearest directory that already exists: on a fresh host /opt/sentinel is not there yet.
probe="$APP"; while [ ! -e "$probe" ]; do probe="$(dirname "$probe")"; done
avail_kb="$(df -Pk "$probe" | awk 'NR==2{print $4}')"
if [ "${avail_kb:-0}" -lt 307200 ]; then die "Less than 300 MB free where the release goes (${avail_kb:-0} KB at $probe)."; fi
say "node: $("$NODE" --version) · free space ok"

step "Service account and directories"
if [ "$SYSTEM" = 1 ]; then
  if id "$USER_NAME" >/dev/null 2>&1; then say "user $USER_NAME exists"; else run useradd --system --user-group --home-dir /var/lib/sentinel --no-create-home --shell /usr/sbin/nologin "$USER_NAME"; fi
fi
run install -d -m 0755 "$APP" "$APP/releases"
run install -d -m 0750 "$ETC"
run install -d -m 0700 "$STATE" "$BACKUPS"
if [ "$SYSTEM" = 1 ]; then
  run chown root:"$USER_NAME" "$ETC"
  run chown "$USER_NAME":"$USER_NAME" "$STATE" "$BACKUPS"
fi

step "Release files"
DEST="$APP/releases/$NAME"
if [ -d "$DEST" ]; then
  say "release $NAME is already unpacked; reusing it"
else
  tmp="$APP/releases/.unpack-$NAME"
  [ ! -e "$tmp" ] || die "Leftover $tmp from an interrupted run. Inspect it and remove it yourself, then re-run."
  run mkdir "$tmp"
  run tar -xzf "$TARBALL" -C "$tmp" --no-same-owner
  if [ "$APPLY" = 1 ]; then
    [ -f "$tmp/$NAME/build/src/main.js" ] || die "Tarball does not contain build/src/main.js"
    chmod -R go-w "$tmp/$NAME"
    mv -T "$tmp/$NAME" "$DEST"
    rmdir "$tmp"
  else say "  would run: mv $tmp/$NAME $DEST"; fi
fi

step "Configuration (never overwritten)"
for pair in "sentinel.env.example:sentinel.env:0640" "monitors.example.json:monitors.json:0640"; do
  src="${pair%%:*}"; rest="${pair#*:}"; dst="${rest%%:*}"; mode="${rest##*:}"
  if [ -e "$ETC/$dst" ]; then say "$ETC/$dst exists; left as it is"; else
    run install -m "$mode" "$( [ "$APPLY" = 1 ] && echo "$DEST" || echo "$APP/releases/$NAME" )/deploy/$src" "$ETC/$dst"
    [ "$SYSTEM" = 1 ] && run chown root:"$USER_NAME" "$ETC/$dst"
  fi
done

step "Pre-deploy backup"
BACKUP=""
DB="$STATE/sentinel.db"
if [ -f "$DB" ]; then
  BACKUP="$BACKUPS/pre-$NAME-$(date -u +%Y%m%dT%H%M%SZ)-$$.db"   # the pid keeps two installs in one second from colliding
  if [ "$SYSTEM" = 1 ]; then run runuser -u "$USER_NAME" -- "$NODE" "$DEST/build/scripts/backup.js" "$DB" "$BACKUP"; else run "$NODE" "$DEST/build/scripts/backup.js" "$DB" "$BACKUP"; fi
else say "no database yet; nothing to back up"; fi

step "Switch to the new release"
PREVIOUS=""
[ -L "$APP/current" ] && PREVIOUS="$(readlink -f "$APP/current")"
say "previous: ${PREVIOUS:-none}"
if [ "$APPLY" = 1 ]; then
  ln -sfn "$DEST" "$APP/current.new"
  mv -T "$APP/current.new" "$APP/current"
  { printf 'PREVIOUS=%s\nCURRENT=%s\nBACKUP=%s\nAT=%s\n' "$PREVIOUS" "$DEST" "$BACKUP" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"; } > "$STATE/last-deploy.txt"
  chmod 0600 "$STATE/last-deploy.txt"
else say "  would point $APP/current at $DEST and record the previous release for rollback"; fi

if [ "$SYSTEM" = 0 ]; then say ""; say "Rehearsal inside $ROOT finished. Users, systemd and health checks were skipped."; exit 0; fi

step "systemd units"
for unit in sentinel.service sentinel-backup.service sentinel-backup.timer; do
  if [ "$APPLY" = 1 ] && cmp -s "$DEST/deploy/$unit" "$UNITS/$unit" 2>/dev/null; then say "$unit unchanged"; else run install -m 0644 "$DEST/deploy/$unit" "$UNITS/$unit"; fi
done
run systemctl daemon-reload
run systemctl enable sentinel.service sentinel-backup.timer

step "Start"
has_operator=0
if [ "$APPLY" = 1 ]; then
  set -a; . "$ETC/sentinel.env"; set +a
  if runuser -u "$USER_NAME" -- env SENTINEL_DB="${SENTINEL_DB:-$DB}" "$NODE" "$DEST/build/scripts/auth.js" list 2>/dev/null | grep -q "operator"; then has_operator=1; fi
fi
if [ "$APPLY" = 1 ] && [ "$has_operator" = 0 ]; then
  say "No operator account exists yet, and cloud mode refuses to start without one. Create it (password is prompted, never an argument):"
  say "  sudo -u $USER_NAME env SENTINEL_DB=${SENTINEL_DB:-$DB} $NODE $APP/current/build/scripts/auth.js create <username> operator"
  say "then: sudo systemctl start sentinel   (the timer is already enabled)"
  run systemctl start sentinel-backup.timer
  exit 0
fi
run systemctl restart sentinel.service
run systemctl start sentinel-backup.timer
if [ "$APPLY" = 1 ]; then
  port="${SENTINEL_PORT:-4317}"
  ok=0
  for _ in $(seq 1 30); do
    if curl -fsS -m 2 "http://127.0.0.1:$port/api/health" 2>/dev/null | grep -q '"ok":true'; then ok=1; break; fi
    sleep 1
  done
  if [ "$ok" = 1 ]; then say "healthy: http://127.0.0.1:$port/api/health"; else
    say "The service did not become healthy within 30 s. journalctl -u sentinel -n 50 --no-pager shows why."
    say "Roll back with: sudo $DEST/deploy/rollback.sh --apply   (add --restore-db if the new release changed the database schema)"
    exit 1
  fi
else say "  would wait for http://127.0.0.1:<port>/api/health"; fi
say ""; say "Done."
