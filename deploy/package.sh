#!/usr/bin/env bash
# Build a release tarball from this checkout. Run on a development machine, not on the VM.
#   deploy/package.sh [--allow-dirty] [output-dir]      (default output: ./releases, which is git-ignored)
# The artifact holds exactly what the service reads at run time. There are no runtime dependencies, so no node_modules.
# For a reproducible release, run it in a fresh clone after `npm ci --ignore-scripts`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
DIRTY=0; OUT=releases
for arg in "$@"; do case "$arg" in --allow-dirty) DIRTY=1;; -*) echo "Unknown option: $arg" >&2; exit 2;; *) OUT="$arg";; esac; done
REV="$(git rev-parse --short=12 HEAD)"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  [ "$DIRTY" = 1 ] || { echo "Refusing to package: tracked files have uncommitted changes. Commit first so the release matches a commit (or pass --allow-dirty for a rehearsal)." >&2; exit 1; }
  REV="$REV-dirty"
fi
[ "${SENTINEL_PACKAGE_SKIP_BUILD:-}" = 1 ] || npm run build >/dev/null
[ -f build/src/main.js ] || { echo "build/src/main.js is missing; run npm run build." >&2; exit 1; }
mkdir -p "$OUT"
NAME="${SENTINEL_PACKAGE_NAME:-sentinel-$REV}"
case "$NAME" in sentinel-*[!A-Za-z0-9._-]*|sentinel-) echo "Invalid release name: $NAME" >&2; exit 2;; sentinel-*) ;; *) echo "Invalid release name: $NAME" >&2; exit 2;; esac
STAGE="$(mktemp -d)"
trap 'rm -rf -- "$STAGE"' EXIT
mkdir -p "$STAGE/$NAME"
cp -r build web deploy package.json .nvmrc "$STAGE/$NAME/"
rm -rf -- "$STAGE/$NAME/build/test"
find "$STAGE/$NAME/web" -name '*.ts' -delete
rm -f -- "$STAGE/$NAME/deploy/package.sh"
printf '%s\n' "$REV" > "$STAGE/$NAME/REVISION"
TIME="$(git log -1 --format=%ct)"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$TIME" -C "$STAGE" -czf "$OUT/$NAME.tar.gz" "$NAME"
( cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256" )
echo "Wrote $OUT/$NAME.tar.gz"
cat "$OUT/$NAME.tar.gz.sha256"
