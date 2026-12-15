#!/usr/bin/env bash
# A small real job for demonstrating heartbeats. It does verifiable work and reports success ONLY after checking it.
# Stop it (Ctrl-C) and Sentinel notices the silence once the expected interval plus grace has passed.
#   demo-job.sh [seconds-between-runs]      default 45; use the same value (plus grace) as the monitor's interval
# Environment: SENTINEL_URL, SENTINEL_HB_ID, SENTINEL_HB_TOKEN_FILE, optional DEMO_WORKDIR (default: a private temp dir).
set -euo pipefail
INTERVAL="${1:-45}"
case "$INTERVAL" in ''|*[!0-9]*) echo "Interval must be whole seconds." >&2; exit 2;; esac
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${DEMO_WORKDIR:-$(mktemp -d)}"
mkdir -p "$WORK"; chmod 700 "$WORK"
echo "demo job: working in $WORK, one run every ${INTERVAL}s. Ctrl-C to stop."
n=0
while true; do
  n=$((n + 1))
  before=0; [ -f "$WORK/ledger.txt" ] && before="$(wc -l < "$WORK/ledger.txt")"
  # The work: append a line to a ledger, then check that the ledger really grew by exactly one line.
  printf 'run %s at %s\n' "$n" "$(date -u +%FT%TZ)" >> "$WORK/ledger.txt"
  after="$(wc -l < "$WORK/ledger.txt")"
  if [ "$after" -ne $((before + 1)) ]; then echo "run $n: the ledger did not grow; NOT reporting success." >&2
  else
    if SENTINEL_RUN_ID="demo-$(date -u +%Y%m%dT%H%M%SZ)-$n" "$HERE/curl-ping.sh" >/dev/null; then echo "run $n: ok, heartbeat sent"; else echo "run $n: work done but Sentinel could not be reached" >&2; fi
  fi
  sleep "$INTERVAL"
done
