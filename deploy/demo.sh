#!/usr/bin/env bash
# Drive one heartbeat monitor on a Sentinel VM, for demonstrations and acceptance tests. Run on the VM, with sudo.
# Install once:  sudo install -m 0755 /opt/sentinel/current/deploy/demo.sh /usr/local/bin/sentinel-demo
#
#   sudo sentinel-demo resume      start watching the demo monitor; its deadline starts now
#   sudo sentinel-demo beat        send a heartbeat every 20 s; press Ctrl-C to make the "job" go quiet
#   sudo sentinel-demo pause       stop watching it, so it cannot raise an incident
#   sudo sentinel-demo status      its state, recent incidents and recent notifications
#   sudo sentinel-demo laptop-off  unattended 27-minute run: healthy, silent for 15 min, healthy again, then paused
#   sudo sentinel-demo cancel      end a laptop-off run early and pause the monitor
#
# Setup: create a heartbeat monitor in the dashboard (every 1 minute, 30 seconds of grace), pause it, and put its id in
# /etc/sentinel/demo-hb-id and its one-time token in /etc/sentinel/demo-hb-token (both 0400, owner sentinel).
# Only that monitor is touched. A missed heartbeat on it is a real incident and sends a real alert.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run this with sudo." >&2; exit 2; }
ID_FILE=/etc/sentinel/demo-hb-id
TOKEN_FILE=/etc/sentinel/demo-hb-token
DB=/var/lib/sentinel/sentinel.db
APP=/opt/sentinel/current/build/src
NODE=/opt/node/bin/node
UNIT=sentinel-laptop-off-test
EVERY=20
[ -r "$ID_FILE" ] && [ -r "$TOKEN_FILE" ] || { echo "Set up $ID_FILE and $TOKEN_FILE first; see the top of this script." >&2; exit 2; }
id="$(cat "$ID_FILE")"
[[ "$id" =~ ^[A-Za-z0-9_.-]+$ ]] || { echo "$ID_FILE does not hold a monitor id." >&2; exit 2; }

now() { date -u '+%H:%M:%S UTC'; }
set_state() { # pause | resume, through the same functions the dashboard uses, so it is audited
  sudo -u sentinel "$NODE" --no-warnings --input-type=module -e '
    const [app, db, id, verb] = process.argv.slice(1);
    const { Store } = await import(app + "/store.js");
    const monitors = await import(app + "/monitors.js");
    const store = new Store(db);
    monitors[verb + "Monitor"](store, id, { actor: "demo-cli", now: Date.now() });
    store.close();
  ' "$APP" "$DB" "$id" "$1"
  echo "$(now)  demo monitor ${1}d"
}
send_one() {
  local code
  # The token goes to curl on stdin, so it is never in a process's arguments.
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$(cat "$TOKEN_FILE")" | curl -sS -m 10 -X POST -K - -o /dev/null -w '%{http_code}' "http://127.0.0.1:4318/hb/$id")" || code="no answer"
  case "$code" in
    200) echo "$(now)  heartbeat accepted" ;;
    409) echo "$(now)  the demo monitor is paused. Run: sudo sentinel-demo resume"; return 1 ;;
    *) echo "$(now)  heartbeat not accepted ($code)"; return 1 ;;
  esac
}
beat_for() {
  local end=$(( $(date +%s) + $1 ))
  while [ "$(date +%s)" -lt "$end" ]; do send_one || true; sleep "$EVERY"; done
}

case "${1:-}" in
  resume) set_state resume ;;
  pause) set_state pause ;;
  beat)
    trap 'echo; echo "$(now)  stopped sending. Sentinel opens an incident about 90 seconds after the last accepted heartbeat."; exit 0' INT
    echo "A heartbeat every $EVERY seconds. Press Ctrl-C to stop."
    while true; do send_one || exit 1; sleep "$EVERY"; done ;;
  status)
    sudo -u sentinel "$NODE" --no-warnings -e '
      const { DatabaseSync } = require("node:sqlite");
      const [path, id] = process.argv.slice(1);
      const db = new DatabaseSync(path, { readOnly: true });
      const at = ms => ms ? new Date(Number(ms)).toISOString().slice(11, 19) + " UTC" : "-";
      const m = JSON.parse(db.prepare("SELECT data FROM monitors WHERE id = ?").get(id).data);
      console.log(`${m.name}: ${m.paused ? "paused" : m.status}, last heartbeat ${at(m.lastSignalAt)}`);
      for (const row of db.prepare("SELECT state, data FROM incidents WHERE monitor_id = ? ORDER BY rowid DESC LIMIT 4").all(id)) {
        const i = JSON.parse(row.data);
        console.log(`  incident      ${row.state.padEnd(12)} opened ${at(i.createdAt)}   last change ${at(i.updatedAt)}`);
      }
      for (const row of db.prepare("SELECT kind, state, created_at, sent_at FROM outbox WHERE monitor_id = ? ORDER BY rowid DESC LIMIT 6").all(id))
        console.log(`  notification  ${row.state.padEnd(12)} queued ${at(row.created_at)}   sent ${at(row.sent_at)}   ${row.kind}`);
    ' "$DB" "$id"
    if systemctl is-active --quiet "$UNIT.service"; then echo "A laptop-off run is in progress."; fi ;;
  laptop-off)
    if systemctl is-active --quiet "$UNIT.service"; then echo "A laptop-off run is already in progress. See: sudo sentinel-demo status"; exit 1; fi
    systemd-run --quiet --collect --unit="$UNIT" "$(readlink -f "$0")" _laptop-off-run
    echo "$(now)  laptop-off test started. It runs entirely on this VM."
    echo "  now            heartbeats are arriving. Shut your laptop down within 5 minutes."
    echo "  after  ~8 min  the heartbeats have stopped: an ALERT should reach your phone"
    echo "  after ~21 min  the heartbeats are back: a RECOVERED message should reach your phone"
    echo "  after ~27 min  the run pauses the demo monitor and ends" ;;
  _laptop-off-run)
    trap 'set_state pause || true' EXIT
    set_state resume
    beat_for 360
    echo "$(now)  going quiet for 15 minutes"
    sleep 900
    echo "$(now)  sending again"
    beat_for 360 ;;
  cancel)
    systemctl stop "$UNIT.service" 2>/dev/null || true
    set_state pause ;;
  *) echo "Usage: sudo sentinel-demo resume | beat | pause | status | laptop-off | cancel" >&2; exit 2 ;;
esac
