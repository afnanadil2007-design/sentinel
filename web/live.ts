import type { Overview, MonitorSummary, MonitorState, HealthCell, Monitor, Observation, Mode } from '../src/types.js';
import type { OutboxRow } from '../src/notify.js';
import { esc, icon, ago, stamp, fullDate } from './dom.js';

export interface ViewCtx { deployment: 'local' | 'cloud'; role: 'operator' | 'viewer'; mode: Mode; now: number }
export interface MonitorDetailData {
    monitor: Monitor;
    summary: MonitorSummary | null;
    observations: Observation[];
    heartbeat: { credential: { exists: boolean; createdAt: number | null; rotatedAt: number | null }; status: { state: string; deadline: number }; signals: { runId: string | null; receivedAt: number }[] } | null;
}
export interface NotificationData { state: 'not-configured' | 'enabled' | 'disabled'; pending: number; failed: number; lastSentAt: number | null; deliveries: OutboxRow[] }

export const STATE_LABEL: Record<MonitorState, string> = {
    healthy: 'Healthy', failing: 'Failing', overdue: 'Heartbeat overdue', unknown: 'Unknown', pending: 'Waiting for first result',
    stale: 'Stale · no recent check', paused: 'Paused', archived: 'Archived',
};
const CELL_LABEL: Record<HealthCell, string> = { healthy: 'healthy', failing: 'failure observed', unknown: 'unknown', none: 'no data' };
const KIND_LABEL = { http: 'HTTP', tls: 'TLS', heartbeat: 'Heartbeat' } as const;
const SOURCE_LABEL = { sample: 'Sample', config: 'Config file', ui: 'Added in UI' } as const;

export const stateBadge = (state: MonitorState) => `<span class="badge state-${state}"><span class="status-dot"></span>${esc(STATE_LABEL[state])}</span>`;
export function span(ms: number | null | undefined): string {
    if (ms === null || ms === undefined) return '—';
    if (ms % 86_400_000 === 0) return `${ms / 86_400_000} day${ms === 86_400_000 ? '' : 's'}`;
    if (ms % 3_600_000 === 0) return `${ms / 3_600_000} h`;
    if (ms % 60_000 === 0) return `${ms / 60_000} min`;
    return `${Math.round(ms / 1000)} s`;
}
const hourLabel = (at: number) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
export function strip(cells: HealthCell[], start: number, bucketMs: number): string {
    const count = (kind: HealthCell) => cells.filter(c => c === kind).length;
    const label = `Last 24 hours, one cell per hour: ${count('healthy')} healthy, ${count('failing')} with failures, ${count('unknown')} unknown, ${count('none')} without data.`;
    return `<span class="strip" role="img" aria-label="${esc(label)}">${cells.map((c, i) => `<span class="cell ${c}" title="${esc(hourLabel(start + i * bucketMs))} · ${CELL_LABEL[c]}"></span>`).join('')}</span>`;
}
const legend = () => `<ul class="strip-legend" aria-label="Health strip legend">${(['healthy', 'failing', 'unknown', 'none'] as HealthCell[]).map(c => `<li><span class="cell ${c}" aria-hidden="true"></span>${esc(CELL_LABEL[c][0]!.toUpperCase() + CELL_LABEL[c].slice(1))}</li>`).join('')}</ul>`;
const sourceTag = (source: keyof typeof SOURCE_LABEL) => `<span class="source-tag ${source}">${SOURCE_LABEL[source]}</span>`;

/** One short line that says what was last learned, never more than was measured. */
function lastLine(m: MonitorSummary, now: number): string {
    switch (m.state) {
        case 'overdue': return m.nextExpectedAt ? `Signal was due by ${fullDate(m.nextExpectedAt)}` : 'Signal overdue';
        case 'pending': return m.kind === 'heartbeat' ? (m.nextExpectedAt ? `First signal due by ${fullDate(m.nextExpectedAt)}` : 'Waiting for the first signal') : 'Waiting for the first check';
        case 'paused': return 'Checks are paused';
        case 'archived': return 'Archived';
        default:
            if (m.kind === 'heartbeat') return m.lastSignalAt ? `Last signal ${ago(m.lastSignalAt, now)}` : 'No signal yet';
            return m.lastChecked ? `Last check ${ago(m.lastChecked, now)}` : 'No result yet';
    }
}
function metrics(m: MonitorSummary, mode: Mode): string {
    if (mode === 'sample') return '<span class="metric-none">—</span><small>Synthetic data</small>';
    if (m.uptime24h === null) return `<span class="metric-none">—</span><small>${m.measured24h === 0 ? 'No measured checks' : 'Not enough data'}</small>`;
    return `<strong class="measurement">${m.uptime24h}%</strong><small>${m.measured24h} ${m.measured24h === 1 ? 'check' : 'checks'} in 24 h</small>`;
}

export function overviewView(o: Overview, ctx: ViewCtx): string {
    const attention = o.counts.failing;
    const sampleChip = o.mode === 'sample' ? `<p class="sample-chip">${icon('book')}<span><strong>Fictional sample data.</strong> Nothing on this page was measured. These monitors never contact a service.</span></p>` : '';
    const worker = o.worker.state === 'ok'
        ? `<span class="chip ok">${icon('check')}Checker running · last cycle ${esc(ago(o.worker.lastTick, ctx.now))}</span>`
        : o.worker.state === 'starting' ? `<span class="chip">${icon('clock')}Checker starting</span>`
            : `<span class="chip bad" role="alert">${icon('stop')}Checker has not reported in over a minute${o.worker.lastTick ? ` (last ${esc(ago(o.worker.lastTick, ctx.now))})` : ''}. States below may be out of date.</span>`;
    const n = o.notifications;
    const alerts = o.mode === 'sample' ? '<span class="chip">Alerts are off for the sample workspace</span>'
        : n.state === 'not-configured' ? `<button class="chip link" data-view="notifications">Telegram alerts not configured</button>`
            : n.state === 'disabled' ? `<button class="chip warn link" data-view="notifications">Telegram alerts paused${n.pending ? ` · ${n.pending} held` : ''}</button>`
                : n.failed ? `<button class="chip bad link" data-view="notifications">${n.failed} alert delivery failure${n.failed === 1 ? '' : 's'}</button>`
                    : `<button class="chip ok link" data-view="notifications">Telegram alerts on${n.lastSentAt ? ` · last sent ${esc(ago(n.lastSentAt, ctx.now))}` : ''}</button>`;
    const cards = [
        ['Monitors', String(o.counts.enabled), `${o.counts.paused} paused${o.counts.archived ? ` · ${o.counts.archived} archived` : ''}`, ''],
        ['Healthy', String(o.counts.healthy), 'Latest result is good', 'good'],
        ['Needs attention', String(attention), attention ? 'Failing or overdue' : 'Nothing failing', attention ? 'bad' : ''],
        ['Unknown', String(o.counts.unknown), 'No verified result yet', ''],
    ];
    const rows = o.monitors.map(m => `<tr>
  <th scope="row" data-label="Monitor"><button class="link-button" data-action="open-monitor" data-id="${esc(m.id)}" data-key="open-${esc(m.id)}">${esc(m.name)}</button> ${sourceTag(m.source)}<span class="table-target">${esc(m.target)}</span></th>
  <td data-label="Check"><span class="check-type">${KIND_LABEL[m.kind]}</span></td>
  <td data-label="State">${stateBadge(m.state)}<small class="state-line">${esc(lastLine(m, ctx.now))}</small></td>
  <td data-label="Last 24 hours">${strip(m.strip, o.stripStart, o.bucketMs)}</td>
  <td data-label="Availability" class="metric">${metrics(m, o.mode)}</td>
  <td data-label="Latency" class="metric">${m.lastLatencyMs === null ? '<span class="metric-none">—</span><small>Not measured</small>' : `<strong class="measurement">${m.lastLatencyMs.toLocaleString()} ms</strong><small>last check</small>`}</td>
</tr>`).join('');
    const empty = `<div class="empty-state compact"><span class="empty-icon">${icon('monitor')}</span><h2>No monitors yet</h2><p>Add an HTTP, TLS or heartbeat monitor and Sentinel starts recording real observations. Nothing is shown as healthy until it has been measured.</p>${ctx.role === 'operator' ? `<button class="button primary" data-action="add-monitor" data-key="add-empty">${icon('arrow')}Add a monitor</button>` : '<p>Ask an operator to add the first monitor.</p>'}</div>`;
    return `${sampleChip}<div class="ov-cards">${cards.map(([label, value, note, tone]) => `<div class="ov-card ${tone}"><span class="ov-label">${label}</span><strong class="ov-value">${value}</strong><span class="ov-note">${note}</span></div>`).join('')}
  <button class="ov-card link ${o.incidents.active ? 'bad' : ''}" data-view="incidents" aria-label="${o.incidents.active} active incidents, ${o.incidents.pendingReviews} awaiting review. Open incidents."><span class="ov-label">Active incidents</span><strong class="ov-value">${o.incidents.active}</strong><span class="ov-note">${o.incidents.pendingReviews} awaiting review</span></button></div>
  <div class="ov-chips">${worker}${alerts}</div>
  <section class="monitor-sheet ov-sheet" aria-labelledby="ov-heading">
    <div class="section-heading"><h2 id="ov-heading">Monitors</h2><span>${o.monitors.length ? 'Each cell is one hour · newest on the right' : ''}</span></div>
    ${o.monitors.length ? `${legend()}<div class="monitor-table"><table class="ov-table"><thead><tr><th scope="col">Monitor</th><th scope="col">Check</th><th scope="col">State</th><th scope="col">Last 24 hours</th><th scope="col">Availability</th><th scope="col">Latency</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty}
  </section>`;
}

const scheduleText = (m: Monitor) => m.kind === 'heartbeat' ? `Expects a signal every ${span(m.intervalMs)} + ${span(m.graceMs ?? 0)} grace` : `Every ${span(m.intervalMs)}${m.timeoutMs ? ` · ${span(m.timeoutMs)} timeout` : ''}`;

export function monitorsView(o: Overview, archived: Monitor[], ctx: ViewCtx): string {
    const operator = ctx.role === 'operator' && ctx.mode === 'configured';
    const rows = o.monitors.map(m => `<tr>
  <th scope="row" data-label="Monitor"><button class="link-button" data-action="open-monitor" data-id="${esc(m.id)}" data-key="open-${esc(m.id)}">${esc(m.name)}</button><span class="table-target">${esc(m.target)}</span></th>
  <td data-label="Check"><span class="check-type">${KIND_LABEL[m.kind]}</span></td>
  <td data-label="Schedule">${m.kind === 'heartbeat' ? `Signal every ${span(m.intervalMs)}<small class="state-line">+ ${span(m.graceMs)} grace</small>` : `Every ${span(m.intervalMs)}`}</td>
  <td data-label="Managed by">${sourceTag(m.source)}</td>
  <td data-label="State">${stateBadge(m.state)}<small class="state-line">${esc(lastLine(m, ctx.now))}</small></td>
</tr>`).join('');
    const old = archived.length ? `<details class="archived-list"><summary>Archived monitors (${archived.length})</summary><ul>${archived.map(m => `<li><button class="link-button" data-action="open-monitor" data-id="${esc(m.id)}" data-key="open-${esc(m.id)}">${esc(m.name)}</button><span>${KIND_LABEL[m.kind]} · archived${m.updatedAt ? ` ${esc(fullDate(m.updatedAt))}` : ''}</span></li>`).join('')}</ul><p class="hint">History and incident evidence for archived monitors stay readable.</p></details>` : '';
    return `<section class="monitor-sheet" aria-labelledby="mon-heading">
  <div class="section-heading"><h2 id="mon-heading">${o.monitors.length} ${o.mode === 'sample' ? 'sample' : 'live'} monitor${o.monitors.length === 1 ? '' : 's'}</h2>
  ${operator ? `<button class="button primary small" data-action="add-monitor" data-key="add-monitor">${icon('arrow')}Add monitor</button>` : `<span>${o.mode === 'sample' ? 'Synthetic fixtures · no requests' : 'Read-only session'}</span>`}</div>
  ${o.monitors.length ? `<div class="monitor-table"><table class="ov-table"><thead><tr><th scope="col">Monitor</th><th scope="col">Check</th><th scope="col">Schedule</th><th scope="col">Managed by</th><th scope="col">State</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state compact"><h2>No monitors</h2><p>${o.mode === 'sample' ? 'The sample workspace has no monitors.' : 'Add a monitor to begin. Config-file monitors appear here too and stay read-only until you take them over.'}</p></div>`}
  ${old}
  ${o.mode === 'configured' ? '<p class="hint ownership-hint">Monitors from the configuration file are managed there. Monitors added here are managed here; the file never edits or removes them.</p>' : ''}
</section>`;
}

function snippets(m: Monitor): string {
    const path = `/hb/${m.id}`;
    return `<div class="snippets">
  <p class="hint">Keep the token in a protected file or secret store and load it into <code>SENTINEL_HB_TOKEN</code>. Do not paste it into a script. <code>SENTINEL_URL</code> is the heartbeat address your job can reach, for example <code>http://127.0.0.1:4317</code> on the same machine.</p>
  <details open><summary>curl (shell, cron, systemd timer)</summary><pre class="code-block"># The header goes to curl on stdin, so the token is not in any process's arguments.
printf 'header = "Authorization: Bearer %s"\\n' "$SENTINEL_HB_TOKEN" | \\
  curl -fsS -m 10 -X POST -K - "$SENTINEL_URL${esc(path)}"</pre></details>
  <details><summary>Python (standard library)</summary><pre class="code-block">import os, urllib.request
req = urllib.request.Request(
    os.environ["SENTINEL_URL"] + "${esc(path)}", method="POST",
    headers={"Authorization": "Bearer " + os.environ["SENTINEL_HB_TOKEN"]})
urllib.request.urlopen(req, timeout=10).read()</pre></details>
  <details><summary>Node.js</summary><pre class="code-block">await fetch(process.env.SENTINEL_URL + "${esc(path)}", {
  method: "POST",
  headers: { authorization: "Bearer " + process.env.SENTINEL_HB_TOKEN },
  signal: AbortSignal.timeout(10_000),
});</pre></details>
  <p class="hint">Optional: send <code>{"runId":"…"}</code> as JSON so a retried request is not counted twice. Send the signal only after the job has really finished.</p>
</div>`;
}

export function monitorDetailView(d: MonitorDetailData, o: Overview | null, ctx: ViewCtx): string {
    const m = d.monitor, s = d.summary;
    const state: MonitorState = m.archived ? 'archived' : s?.state ?? 'unknown';
    const operator = ctx.role === 'operator' && ctx.mode === 'configured' && !m.archived;
    const owner = m.source ?? (m.mode === 'sample' ? 'sample' : 'config');
    const ui = owner === 'ui';
    const actions = operator ? `<div class="md-actions" role="group" aria-label="Monitor actions">
    ${ui ? `<button class="button secondary small" data-action="edit-monitor" data-id="${esc(m.id)}" data-key="edit">Edit</button>
    <button class="button secondary small" data-action="${m.paused ? 'resume-monitor' : 'pause-monitor'}" data-id="${esc(m.id)}" data-key="pause">${m.paused ? 'Resume' : 'Pause'}</button>
    ${m.kind === 'heartbeat' ? `<button class="button secondary small" data-action="rotate-token" data-id="${esc(m.id)}" data-key="rotate">Rotate token</button>${d.heartbeat?.credential.exists ? `<button class="button quiet small" data-action="revoke-token" data-id="${esc(m.id)}" data-key="revoke">Revoke token</button>` : ''}` : ''}
    <button class="button quiet small danger" data-action="archive-monitor" data-id="${esc(m.id)}" data-key="archive">Archive</button>`
        : owner === 'config' ? `<button class="button secondary small" data-action="takeover-monitor" data-id="${esc(m.id)}" data-key="takeover">Take over in UI</button>` : ''}
  </div>` : '';
    const notice = m.archived ? '<p class="historical-notice">This monitor is archived. It no longer runs, and its token (if any) was revoked. History stays readable.</p>'
        : owner === 'config' ? '<p class="ownership-note">Managed by the configuration file. Change it there, or take it over to edit it in this interface. Taking over is not reversed by the file.</p>'
            : m.paused ? '<p class="ownership-note warn">Paused. No checks run and a heartbeat signal is refused until you resume. Resuming starts from Unknown.</p>' : '';
    const facts: [string, string][] = [
        ['Check', KIND_LABEL[m.kind]],
        [m.kind === 'heartbeat' ? 'Description' : 'Target', m.target],
        ['Schedule', scheduleText(m)],
        ['Managed by', SOURCE_LABEL[owner as keyof typeof SOURCE_LABEL]],
    ];
    if (m.kind === 'tls') facts.push(['Warns at', `${m.warnDays} days before expiry`]);
    if (m.kind === 'heartbeat') facts.push(['Last signal', m.lastSignalAt ? `${fullDate(m.lastSignalAt)} (${ago(m.lastSignalAt, ctx.now)})` : 'None yet'], ['Next signal due by', s?.nextExpectedAt ? fullDate(s.nextExpectedAt) : '—']);
    else facts.push(['Last check', m.lastChecked ? `${fullDate(m.lastChecked)} (${ago(m.lastChecked, ctx.now)})` : 'None yet']);
    if (m.createdAt) facts.push(['Added', fullDate(m.createdAt)]);
    const hb = d.heartbeat;
    const credential = m.kind === 'heartbeat' && hb ? `<section class="md-block" aria-labelledby="hb-title"><h3 id="hb-title">Send a heartbeat</h3>
    <p>${hb.credential.exists ? `A token is active (${hb.credential.rotatedAt ? `rotated ${esc(fullDate(hb.credential.rotatedAt))}` : `created ${esc(fullDate(hb.credential.createdAt ?? m.createdAt ?? 0))}`}). Sentinel stores only a digest, so it cannot show it again. Rotate to get a new one; the old one stops working at once.` : 'No token is active. Rotate to issue one.'}</p>
    ${hb.credential.exists || m.archived ? snippets(m) : ''}
    ${hb.signals.length ? `<details><summary>Recent signals (${hb.signals.length})</summary><ul class="plain-list">${hb.signals.map(sig => `<li>${esc(fullDate(sig.receivedAt))}${sig.runId ? ` · run <code>${esc(sig.runId)}</code>` : ''}</li>`).join('')}</ul></details>` : ''}</section>` : '';
    const obs = d.observations.length ? `<ol class="md-observations">${d.observations.map(x => `<li><time>${esc(stamp(x.at))}<small>${esc(new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))}</small></time><span class="timeline-dot ${x.outcome}"></span><div><strong>${x.outcome === 'healthy' ? 'Healthy' : x.outcome === 'unknown' ? 'Unknown' : 'Failure'}</strong><p>${esc(x.message)}</p></div></li>`).join('')}</ol>` : '<p class="hint">No observations recorded yet. A new monitor shows Unknown until its first result.</p>';
    return `<section class="monitor-sheet md" aria-labelledby="md-title">
  <button class="text-button back" data-action="back-monitors" data-key="back"><span aria-hidden="true">&larr;</span> All monitors</button>
  <div class="md-head"><h2 id="md-title">${esc(m.name)}</h2>${stateBadge(state)}</div>
  ${s?.activeIncidentId ? `<p class="ownership-note warn">An incident is active for this monitor. <button class="link-button" data-incident-open="${esc(s.activeIncidentId)}" data-key="to-incident">Open the incident</button></p>` : ''}
  ${notice}${actions}
  <dl class="md-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  ${s && o ? `<div class="md-strip"><h3>Last 24 hours</h3>${strip(s.strip, o.stripStart, o.bucketMs)}${legend()}<p class="hint">${s.uptime24h === null ? 'No measured checks in this window.' : `${s.uptime24h}% healthy across ${s.measured24h} measured checks. Unknown results are not counted.`}${s.lastLatencyMs === null ? '' : ` Last latency ${s.lastLatencyMs.toLocaleString()} ms.`} Figures cover the current configuration only; results from before a target or schedule change stay in the history below.</p></div>` : ''}
  ${credential}
  <section class="md-block" aria-labelledby="obs-title"><h3 id="obs-title">Recent observations</h3>${obs}</section>
</section>`;
}

const field = (id: string, label: string, control: string, help = '') => `<div class="field"><label for="${id}">${label}</label>${control}${help ? `<small id="${id}-help">${help}</small>` : ''}</div>`;
const UNITS: [string, number][] = [['seconds', 1000], ['minutes', 60_000], ['hours', 3_600_000], ['days', 86_400_000]];
function duration(id: string, label: string, ms: number, help: string, unitsFrom = 0): string {
    const unit = [...UNITS].reverse().find(([, size]) => ms % size === 0) ?? UNITS[0]!;
    const usable = UNITS.slice(unitsFrom);
    return `<div class="field duration"><label for="${id}">${label}</label><div class="duration-row"><input id="${id}" name="${id}" type="number" min="1" step="1" required inputmode="numeric" value="${ms / unit[1]}" aria-describedby="${id}-help"><select name="${id}Unit" aria-label="${label} unit">${usable.map(([name, size]) => `<option value="${size}" ${size === unit[1] ? 'selected' : ''}>${name}</option>`).join('')}</select></div><small id="${id}-help">${help}</small></div>`;
}
/** The add/edit form. Fields that do not apply to the chosen kind are hidden and disabled so they are never sent. */
export function monitorForm(existing: Monitor | null): string {
    const kind = existing?.kind ?? 'http';
    const group = (k: string, body: string) => `<fieldset class="kind-fields" data-kind-group="${k}" ${k === kind ? '' : 'hidden disabled'}>${body}</fieldset>`;
    const kinds = existing ? '' : `<fieldset class="kind-choice"><legend>What should Sentinel watch?</legend>${([['http', 'Website or API', 'Sentinel requests a URL and expects HTTP 2xx.'], ['tls', 'TLS certificate', 'Sentinel checks certificate expiry and trust.'], ['heartbeat', 'Heartbeat', 'Your job reports in. A missed signal opens an incident.']] as const).map(([k, title, text]) => `<label class="kind-option"><input type="radio" name="kind" value="${k}" ${k === kind ? 'checked' : ''}><span><strong>${title}</strong><small>${text}</small></span></label>`).join('')}</fieldset>`;
    const interval = existing?.intervalMs ?? (kind === 'heartbeat' ? 3_600_000 : 60_000);
    return `${kinds}
  ${field('m-name', 'Name', `<input id="m-name" name="name" required maxlength="100" autocomplete="off" value="${esc(existing?.name ?? '')}" aria-describedby="m-name-help">`, 'Shown in the dashboard and in alerts. Must be unique among live monitors.')}
  ${group('http', `${field('m-target-http', 'URL', `<input id="m-target-http" name="target" type="url" required inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://example.org/health" value="${existing && existing.kind === 'http' ? esc(existing.target) : ''}" aria-describedby="m-target-http-help">`, 'Public http:// or https:// address. Private, loopback and internal addresses are refused.')}
    ${duration('m-interval-http', 'Check every', existing?.kind === 'http' ? interval : 60_000, 'At least 10 seconds.')}
    ${duration('m-timeout-http', 'Give up after', existing?.timeoutMs ?? 5000, 'Between 1 and 30 seconds.')}`)}
  ${group('tls', `${field('m-target-tls', 'Host or HTTPS URL', `<input id="m-target-tls" name="target" required autocomplete="off" spellcheck="false" placeholder="example.org" value="${existing && existing.kind === 'tls' ? esc(existing.target) : ''}" aria-describedby="m-target-tls-help">`, 'The certificate presented by this host is checked on port 443 or the port you give.')}
    ${duration('m-interval-tls', 'Check every', existing?.kind === 'tls' ? interval : 3_600_000, 'At least 10 seconds. Hourly is plenty.')}
    ${field('m-warn', 'Warn when fewer than this many days remain', `<input id="m-warn" name="warnDays" type="number" min="1" max="90" step="1" required value="${existing?.warnDays ?? 14}" aria-describedby="m-warn-help">`, 'Between 1 and 90 days.')}`)}
  ${group('heartbeat', `${duration('m-interval-hb', 'Expect a signal every', existing?.kind === 'heartbeat' ? interval : 3_600_000, 'From 30 seconds to 31 days. Match how often the job runs.')}
    ${duration('m-grace-hb', 'Allow this much lateness', existing?.graceMs ?? 300_000, 'Grace from 10 seconds to 7 days. The incident opens only after interval plus grace.')}
    ${field('m-desc', 'Description (optional)', `<input id="m-desc" name="description" maxlength="200" autocomplete="off" value="${existing?.kind === 'heartbeat' && existing.target && !existing.target.startsWith('Heartbeat from ') ? esc(existing.target) : ''}" aria-describedby="m-desc-help">`, 'What this job does. Shown with the monitor; not sent anywhere.')}`)}`;
}
const num = (form: FormData, id: string) => Number(form.get(id));
/** Reads the form into the request body for the selected kind, in milliseconds. */
export function readMonitorForm(form: HTMLFormElement, existing: Monitor | null): Record<string, unknown> {
    const data = new FormData(form);
    const kind = existing?.kind ?? String(data.get('kind') ?? 'http');
    const ms = (id: string) => Math.round(num(data, id) * Number(data.get(`${id}Unit`) || 1));
    const body: Record<string, unknown> = { name: String(data.get('name') ?? '').trim() };
    if (!existing) body.kind = kind;
    if (kind === 'http') Object.assign(body, { target: String(data.get('target') ?? '').trim(), intervalMs: ms('m-interval-http'), timeoutMs: ms('m-timeout-http') });
    else if (kind === 'tls') Object.assign(body, { target: String(data.get('target') ?? '').trim(), intervalMs: ms('m-interval-tls'), warnDays: num(data, 'warnDays') });
    else {
        Object.assign(body, { intervalMs: ms('m-interval-hb'), graceMs: ms('m-grace-hb') });
        const description = String(data.get('description') ?? '').trim();
        if (description) body.target = description; else if (existing) body.target = `Heartbeat from ${body.name}`;
    }
    return body;
}

export function secretView(m: { id: string; name: string }, token: string, reason: 'created' | 'rotated'): string {
    return `<p>${reason === 'created' ? 'Monitor created.' : 'A new token is active. The previous token no longer works.'} Copy the token for <strong>${esc(m.name)}</strong> now. Sentinel keeps only a digest and cannot show it again.</p>
  <div class="secret-row"><code id="secret-value" class="secret" tabindex="0" aria-label="Heartbeat token">${esc(token)}</code><button class="button secondary small" data-action="copy-secret" data-key="copy">Copy</button></div>
  <p id="copy-status" class="hint" role="status"></p>
  <ul class="plain-list"><li>Store it in a protected file or secret store, not in the script.</li><li>It is never logged and never sent back by the API.</li><li>If it leaks, rotate it on the monitor page.</li></ul>`;
}

const DELIVERY_LABEL: Record<OutboxRow['state'], string> = { pending: 'Queued', sending: 'Sending', sent: 'Delivered to Telegram', failed: 'Failed', expired: 'Expired · not delivered' };
const KIND_TEXT = { 'incident.opened': 'Incident opened', 'incident.resolved': 'Incident recovered', test: 'Test message' } as const;
export function notificationsView(n: NotificationData, ctx: ViewCtx): string {
    const operator = ctx.role === 'operator';
    const status = n.state === 'not-configured' ? ['bad', 'Not configured', 'This server has no Telegram bot token and chat. Incidents are still recorded here and in the audit log, but nothing is sent. Add both as protected files, restart Sentinel, then send a test. See docs/OPERATIONS.md.']
        : n.state === 'disabled' ? ['warn', 'Paused', 'Events are held, not lost. They are sent when you resume, unless they are older than 24 hours.']
            : ['ok', 'On', 'An alert is sent when an incident opens and a recovery notice when it resolves.'];
    const rows = n.deliveries.map(r => `<tr>
  <td data-label="When">${esc(fullDate(r.createdAt))}</td><td data-label="Event">${esc(KIND_TEXT[r.kind])}</td>
  <td data-label="Status"><span class="badge delivery-${r.state}"><span class="status-dot"></span>${esc(DELIVERY_LABEL[r.state])}</span>${r.state === 'pending' && r.attempts ? `<small class="state-line">Retry ${esc(ago(r.nextAttemptAt, Date.now()).replace(' ago', ''))} · attempt ${r.attempts}</small>` : ''}</td>
  <td data-label="Attempts">${r.attempts}</td><td data-label="Detail">${r.lastError ? esc(r.lastError) : r.sentAt ? `Sent ${esc(ago(r.sentAt, ctx.now))}` : '—'}</td></tr>`).join('');
    return `<section class="monitor-sheet" aria-labelledby="ntf-title">
  <div class="section-heading"><h2 id="ntf-title">Telegram alerts</h2><span class="chip ${status[0]}">${status[1]}</span></div>
  <p class="ntf-text">${status[2]}</p>
  <ul class="plain-list ntf-facts"><li>Each message holds the severity, monitor name, symptom, episode ID and last healthy time. It never contains the target URL, a token or evidence payloads.</li><li>Delivery is at least once with bounded retries (up to 8). Failures stay visible below.</li><li>Delivery to Telegram is confirmed by the Bot API. Whether it reached a phone is confirmed by the person who receives it.</li></ul>
  ${operator ? `<div class="md-actions"><button class="button secondary small" data-action="notif-toggle" data-enabled="${n.state === 'disabled' ? 'true' : 'false'}" data-key="toggle" ${n.state === 'not-configured' ? 'disabled' : ''}>${n.state === 'disabled' ? 'Resume alerts' : 'Pause alerts'}</button>
  <button class="button secondary small" data-action="notif-test" data-key="test" ${n.state !== 'enabled' ? 'disabled' : ''}>Send a test message</button></div>` : '<p class="hint">Only operators can pause alerts or send a test.</p>'}
  <h3 class="sub-heading">Recent deliveries</h3>
  ${n.deliveries.length ? `<div class="monitor-table"><table class="ov-table"><thead><tr><th scope="col">When</th><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Detail</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="hint">No deliveries yet. A test message and every incident event will be listed here.</p>'}
</section>`;
}
