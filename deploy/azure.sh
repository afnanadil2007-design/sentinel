#!/usr/bin/env bash
# Start, stop and reach an existing Sentinel VM on Azure. Run on your own machine, not on the VM.
#
#   azure.sh status              show the VM's power state
#   azure.sh start               start the VM and confirm it is running
#   azure.sh stop [--no-backup]  take a backup on the VM, deallocate it and confirm that it is deallocated
#   azure.sh connect             open the SSH tunnel to the dashboard (Ctrl-C closes it)
#   azure.sh health              check the service, checker and backups on the VM
#
# Settings are read from ~/.config/sentinel/azure.env (or $SENTINEL_AZURE_ENV); see azure.env.example.
# It only ever starts or deallocates the one VM named there. It creates and deletes nothing.
# Exit codes: 0 done, 1 the operation failed or could not be confirmed, 2 usage or configuration error,
#             3 the Azure target could not be verified, 4 the VM is unreachable or Sentinel is unhealthy.
set -euo pipefail
me="$(basename "$0")"

die() { local code="$1"; shift; printf '%s\n' "$*" >&2; exit "$code"; }
usage() { die 2 "Usage: $me status | start | stop [--no-backup] | connect | health"; }

command="${1:-}"
[ $# -gt 0 ] && shift
no_backup=0
case "$command" in
  status|start|connect|health) [ $# -eq 0 ] || usage ;;
  stop)
    case "${1:-}" in
      '') ;;
      --no-backup) no_backup=1; shift ;;
      *) usage ;;
    esac
    [ $# -eq 0 ] || usage ;;
  *) usage ;;
esac

# --- settings: KEY=VALUE lines, parsed as data. The file is never sourced. ---
config="${SENTINEL_AZURE_ENV:-$HOME/.config/sentinel/azure.env}"
[ -f "$config" ] || die 2 "No settings file at $config. Copy deploy/azure.env.example there and fill it in."
AZURE_SUBSCRIPTION='' AZURE_RESOURCE_GROUP='' AZURE_VM='' SSH_HOST='' SSH_CONFIG='' LOCAL_PORT=4317
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in ''|'#'*) continue ;; esac
  key="${line%%=*}" value="${line#*=}"
  [ "$key" != "$line" ] || die 2 "$config: expected KEY=VALUE, got: $line"
  case "$key" in
    AZURE_SUBSCRIPTION) AZURE_SUBSCRIPTION="$value" ;;
    AZURE_RESOURCE_GROUP) AZURE_RESOURCE_GROUP="$value" ;;
    AZURE_VM) AZURE_VM="$value" ;;
    SSH_HOST) SSH_HOST="$value" ;;
    SSH_CONFIG) SSH_CONFIG="$value" ;;
    LOCAL_PORT) LOCAL_PORT="$value" ;;
    *) die 2 "$config: unknown setting $key" ;;
  esac
done < "$config"
[ -n "$AZURE_SUBSCRIPTION" ] || die 2 "$config: AZURE_SUBSCRIPTION is not set."
[[ "$AZURE_RESOURCE_GROUP" =~ ^[A-Za-z0-9._()-]+$ ]] || die 2 "$config: AZURE_RESOURCE_GROUP is missing or has unexpected characters."
[[ "$AZURE_VM" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die 2 "$config: AZURE_VM is missing or has unexpected characters."
[[ "$SSH_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9._@-]*$ ]] || die 2 "$config: SSH_HOST is missing or has unexpected characters."
[[ "$LOCAL_PORT" =~ ^[0-9]{4,5}$ ]] || die 2 "$config: LOCAL_PORT must be a port number."
ssh_base=()
if [ -n "$SSH_CONFIG" ]; then
  case "$SSH_CONFIG" in '~/'*) SSH_CONFIG="$HOME/${SSH_CONFIG#'~/'}" ;; esac
  [ -f "$SSH_CONFIG" ] || die 2 "$config: SSH_CONFIG points at $SSH_CONFIG, which does not exist."
  ssh_base=(-F "$SSH_CONFIG")
fi
remote() { ssh ${ssh_base[@]+"${ssh_base[@]}"} -o BatchMode=yes -o ConnectTimeout=15 "$SSH_HOST" "$@"; }

# --- Azure: resolve the subscription and VM, and refuse anything that is not exactly the configured one. ---
subscription_id=''
target=()
verify_target() {
  command -v az >/dev/null || die 2 "The Azure CLI (az) is not installed."
  local account id name state vm_id expected
  account="$(az account show --subscription "$AZURE_SUBSCRIPTION" --query "join('|', [id, name, state])" --output tsv)" \
    || die 3 "The Azure CLI cannot see the subscription \"$AZURE_SUBSCRIPTION\". Sign in with: az login"
  IFS='|' read -r id name state <<< "$account"
  [ "$name" = "$AZURE_SUBSCRIPTION" ] || [ "$id" = "$AZURE_SUBSCRIPTION" ] || die 3 "Azure answered with subscription \"$name\", not \"$AZURE_SUBSCRIPTION\". Nothing was changed."
  [ "$state" = Enabled ] || die 3 "Subscription \"$name\" is $state, not Enabled. Nothing was changed."
  subscription_id="$id"
  target=(--subscription "$subscription_id" --resource-group "$AZURE_RESOURCE_GROUP" --name "$AZURE_VM")
  vm_id="$(az vm show "${target[@]}" --query id --output tsv)" \
    || die 3 "No VM named $AZURE_VM in resource group $AZURE_RESOURCE_GROUP could be read. Nothing was changed. This script does not create VMs."
  expected="/subscriptions/$subscription_id/resourcegroups/$AZURE_RESOURCE_GROUP/providers/microsoft.compute/virtualmachines/$AZURE_VM"
  [ "${vm_id,,}" = "${expected,,}" ] || die 3 "Azure answered with a different resource than the configured VM. Nothing was changed."
}
power_state() {
  local code
  code="$(az vm get-instance-view "${target[@]}" --query "instanceView.statuses[?starts_with(code, 'PowerState/')].code | [0]" --output tsv)" \
    || die 1 "Could not read the power state of $AZURE_VM."
  printf '%s\n' "${code#PowerState/}"
}
wait_for_state() { # wanted -> prints the last state seen
  local wanted="$1" state='' i
  for i in $(seq 24); do
    state="$(power_state)"
    [ "$state" = "$wanted" ] && break
    sleep "${SENTINEL_AZURE_POLL_SECONDS:-5}"
  done
  printf '%s\n' "$state"
}

case "$command" in
  status)
    verify_target
    state="$(power_state)"
    case "$state" in
      running) echo "$AZURE_VM is running." ;;
      deallocated) echo "$AZURE_VM is deallocated. Nothing is being monitored. Start it with: $me start" ;;
      stopped) echo "$AZURE_VM is stopped, not deallocated: compute is still billed. Deallocate it with: $me stop" ;;
      *) echo "$AZURE_VM is $state." ;;
    esac ;;
  start)
    verify_target
    if [ "$(power_state)" = running ]; then echo "$AZURE_VM is already running."; exit 0; fi
    echo "Starting $AZURE_VM. This usually takes a minute or two."
    az vm start "${target[@]}" --only-show-errors --output none \
      || die 1 "Azure did not start $AZURE_VM (see the message above). If it mentions capacity, try again later. Nothing else was changed."
    state="$(wait_for_state running)"
    [ "$state" = running ] || die 1 "Azure reports $AZURE_VM as $state, not running. Check again with: $me status"
    echo "$AZURE_VM is running. Sentinel starts by itself; check it with: $me health" ;;
  stop)
    verify_target
    before="$(power_state)"
    if [ "$before" = deallocated ]; then echo "$AZURE_VM is already deallocated."; exit 0; fi
    if [ "$before" = running ] && [ "$no_backup" = 0 ]; then
      echo "Taking a backup on the VM first."
      remote 'sudo systemctl start sentinel-backup.service' </dev/null \
        || die 1 "The backup on the VM did not complete, so the VM was left running. Look at it with: $me health
To deallocate without a new backup, run: $me stop --no-backup"
    fi
    echo "Deallocating $AZURE_VM. This usually takes a minute or two."
    az vm deallocate "${target[@]}" --only-show-errors --output none \
      || die 1 "Azure did not deallocate $AZURE_VM (see the message above). Check the state with: $me status"
    state="$(wait_for_state deallocated)"
    [ "$state" = deallocated ] || die 1 "Azure reports $AZURE_VM as $state: it is not deallocated and may still be billed for compute."
    echo "$AZURE_VM is deallocated. Compute charges have stopped; the disk and a static IP are still billed."
    echo "Sentinel checks nothing and sends no alerts until you run: $me start" ;;
  connect)
    echo "Dashboard: http://127.0.0.1:$LOCAL_PORT  (keep this running; Ctrl-C closes the tunnel)"
    code=0 closed=0
    trap 'closed=1' INT
    ssh ${ssh_base[@]+"${ssh_base[@]}"} -N -o ExitOnForwardFailure=yes -L "127.0.0.1:$LOCAL_PORT:127.0.0.1:4317" "$SSH_HOST" || code=$?
    trap - INT
    if [ "$closed" = 1 ]; then echo "Tunnel closed."; exit 0; fi
    case "$code" in
      0|130) ;;
      *) die 4 "The tunnel did not stay open. Usual causes: the VM is deallocated ($me status), your public IP changed
since the SSH firewall rule was written, or port $LOCAL_PORT is already in use on this machine." ;;
    esac ;;
  health)
    code=0
    remote 'bash -s' <<'REMOTE' || code=$?
bad=0
say() { printf '%-5s %s\n' "$1" "$2"; }
for unit in sentinel.service sentinel-backup.timer; do
  if systemctl is-active --quiet "$unit"; then say ok "$unit is active"; else say FAIL "$unit is not active"; bad=1; fi
done
if answer="$(curl -fsS -m 10 http://127.0.0.1:4317/api/health 2>/dev/null)"; then say ok "Sentinel answers $answer"; else say FAIL "Sentinel does not answer on 127.0.0.1:4317"; bad=1; fi
if release="$(readlink /opt/sentinel/current 2>/dev/null)"; then say ok "release ${release##*/}"; fi
if facts="$(sudo -n -u sentinel /opt/node/bin/node --no-warnings -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1], { readOnly: true });
  const one = sql => Object.values(db.prepare(sql).get())[0];
  const last = one("SELECT max(completed) FROM check_runs");
  console.log(last === null ? -1 : Math.max(0, Math.round((Date.now() - last) / 1000)),
    one("SELECT count(*) FROM incidents WHERE state IN (\x27open\x27, \x27acknowledged\x27)"),
    one("SELECT count(*) FROM outbox WHERE state IN (\x27pending\x27, \x27sending\x27)"));
' /var/lib/sentinel/sentinel.db 2>/dev/null)"; then
  read -r age open queued <<< "$facts"
  if [ "$age" -ge 0 ] && [ "$age" -lt 900 ]; then say ok "checker finished a check ${age}s ago"; else say FAIL "checker has not finished a check in the last 15 minutes"; bad=1; fi
  say info "open incidents: $open, notifications waiting to send: $queued"
else
  say FAIL "the database could not be read"; bad=1
fi
if sudo -n grep -q '^SENTINEL_TELEGRAM_TOKEN_FILE=' /etc/sentinel/sentinel.env 2>/dev/null; then say info "Telegram alerts are configured"; else say info "Telegram alerts are not configured"; fi
newest="$(sudo -n find /var/backups/sentinel -maxdepth 1 -name '*.db' -printf '%T@\n' 2>/dev/null | sort -n | tail -1)"
if [ -n "$newest" ]; then say info "newest backup: $(( ($(date +%s) - ${newest%.*}) / 60 )) min ago"; else say info "no backup found yet"; fi
[ "$bad" = 0 ] || exit 10
REMOTE
    case "$code" in
      0) ;;
      10) die 4 "Sentinel is not healthy; see the FAIL lines above. If the VM has only just started, wait a minute and run this again." ;;
      *) die 4 "Could not reach the VM over SSH. Check that it is running ($me status) and that the SSH firewall rule still allows your public IP." ;;
    esac ;;
esac
