#!/usr/bin/env bash
# Report "this job just finished successfully" to Sentinel. Call it as the LAST step of your job, after a success check.
#   SENTINEL_URL      heartbeat address your job can reach, e.g. http://127.0.0.1:4318
#   SENTINEL_HB_ID    the monitor id shown on its page, e.g. ui-nightly-backup-1a2b3c
#   SENTINEL_HB_TOKEN_FILE   file holding the token (mode 0600). The token is never taken from the command line.
set -euo pipefail
: "${SENTINEL_URL:?set SENTINEL_URL}" "${SENTINEL_HB_ID:?set SENTINEL_HB_ID}" "${SENTINEL_HB_TOKEN_FILE:?set SENTINEL_HB_TOKEN_FILE}"
perm="$(stat -c '%a' "$SENTINEL_HB_TOKEN_FILE")"
case "$perm" in 600|400) ;; *) echo "Refusing: $SENTINEL_HB_TOKEN_FILE has mode $perm, expected 600 or 400." >&2; exit 2;; esac
token="$(cat "$SENTINEL_HB_TOKEN_FILE")"
case "$token" in shb_*[!A-Za-z0-9_-]*|'') echo "Refusing: the token file does not hold a Sentinel heartbeat token." >&2; exit 2;; shb_*) ;; *) echo "Refusing: the token file does not hold a Sentinel heartbeat token." >&2; exit 2;; esac
# The header goes to curl as a config on stdin (printf is a shell builtin), so the token never appears in a process's arguments.
# -f: fail on HTTP errors, -m: never hang, runId: a retry of the same run is not counted twice.
printf 'header = "Authorization: Bearer %s"\n' "$token" | curl -fsS -m 10 -X POST -K - \
  -H 'Content-Type: application/json' \
  -d "{\"runId\":\"${SENTINEL_RUN_ID:-$(date -u +%Y%m%dT%H%M%SZ)}\"}" \
  "$SENTINEL_URL/hb/$SENTINEL_HB_ID"
echo
