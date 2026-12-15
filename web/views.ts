import type { Workspace, IncidentDetail, Proposal, AuditEntry, Incident, Monitor, Observation } from '../src/types.js';
import { activeIncident } from '../src/types.js';
import { evidenceReadiness } from '../src/freshness.js';
import { esc, icon, badge, ago, stamp, fullDate, statusLabel } from './dom.js';
export type Deployment = 'local' | 'cloud';
export const VIEW_TITLE: Record<string, [string, string]> = {
    overview: ['Overview', 'What is running, what is not, and how we know.'],
    incidents: ['Incident workspace', 'Understand what happened. Decide what happens next.'],
    monitors: ['Monitors', 'Known endpoints and jobs, bounded checks, durable observations.'],
    notifications: ['Notifications', 'Where alerts go and whether they arrived.'],
    activity: ['Audit log', 'A durable record of observations, decisions and execution.'],
};
export function shell(workspace: Workspace, selected: string, view: string, deployment: Deployment = 'local', user = ''): string {
    const cloud = deployment === 'cloud';
    const [title, subtitle] = VIEW_TITLE[view] ?? VIEW_TITLE.overview!;
    const pending = workspace.proposals.filter(p => p.state === 'pending').length;
    const active = workspace.incidents.filter(i => activeIncident(i)).length;
    return `<aside class="navigation">
  <a href="#" class="brand" aria-label="Sentinel home">${icon('pulse')}<span>Sentinel<span class="brand-caption">Operations, with evidence.</span>
  </span>
  </a>
  <nav aria-label="Main navigation">${[['overview', 'pulse', 'Overview'], ['incidents', 'inbox', 'Incidents'], ['monitors', 'monitor', 'Monitors'], ['notifications', 'bell', 'Notifications'], ['activity', 'history', 'Audit log']].map(([id, name, label]) => `<button class="nav-item ${view === id ? 'active' : ''}" data-view="${id}" aria-label="${label}" title="${label}" ${view === id ? 'aria-current="page"' : ''}>${icon(name ?? 'pulse')}<span>${label}</span>${id === 'incidents' ? `<span class="nav-count">${active}</span>` : ''}</button>`).join('')}</nav>
  <div class="rail-note">${icon('shield')}<strong>Human in the loop</strong>
  <p>Observe. Verify.<br>Approve deliberately.</p>
  <span class="version">${cloud ? 'Cloud deployment' : 'Local build'} · v0.2</span>
  </div>
  </aside>
  <div class="application">
  <header class="topbar">
  <div class="breadcrumb">Workspace <span aria-hidden="true">/</span> <strong>${esc(title)}</strong>
  </div>
  <div class="top-actions">
  ${cloud ? '' : `<label class="mode-switch">
  <span class="sr-only">Data source</span>
  <select id="mode">
  <option value="sample" ${workspace.mode === 'sample' ? 'selected' : ''}>Sample (synthetic)</option>
  <option value="configured" ${workspace.mode === 'configured' ? 'selected' : ''}>Live monitoring</option>
  </select>
  </label>`}
  <button class="icon-button" data-action="refresh" aria-label="Refresh workspace">${icon('refresh')}</button>
  <button class="session-button" data-action="signout" aria-label="${cloud ? `Sign out ${esc(user)}` : 'End local session'}" title="${cloud ? 'Sign out' : 'Sign out of this local session'}">
  <span class="avatar">${esc((cloud ? user : workspace.session.role).slice(0, 2).toUpperCase())}</span>
  <span>${cloud ? `${esc(user)} · ${workspace.session.role}` : `Local ${workspace.session.role}`}</span>
  </button>
  </div>
  </header>
  <div class="provenance-banner">${icon(workspace.mode === 'sample' ? 'book' : 'shield')}<span>${workspace.mode === 'sample' ? '<strong>Synthetic sample.</strong> Fictional data to explore the approval flow. These monitors never contact a service.' : '<strong>Live monitoring.</strong> Every state comes from a recorded check or heartbeat. Nothing is shown healthy until it is measured.'}</span>
  <span class="provenance-tag">${workspace.mode === 'sample' ? 'Offline · fictional' : cloud ? 'Cloud · live' : 'Local · live'}</span>
  </div>
  <div class="page-heading">
  <div>
  <h1 id="page-title" tabindex="-1">${esc(title)}</h1>
  <p>${esc(subtitle)}</p>
  </div>
  <div class="execution-control">
  <span class="control-status ${workspace.killSwitch ? 'stopped' : ''}">
  <span class="status-dot">
  </span>${workspace.killSwitch ? 'Response execution stopped' : 'Response needs approval'}</span>
  <button class="button small ${workspace.killSwitch ? 'secondary' : 'quiet'}" data-action="kill" title="Blocks response execution. Monitoring and alerts keep running." ${workspace.session.role === 'viewer' ? 'disabled' : ''}>${icon(workspace.killSwitch ? 'shield' : 'stop')}${workspace.killSwitch ? 'Restore execution' : 'Stop execution'}</button>
  </div>
  </div>
  ${workspace.killSwitch ? '<div class="kill-banner" role="alert">Response execution is stopped. Checks and alerts continue. Release the kill switch before approving a response.</div>' : ''}
  <main id="workspace" tabindex="-1">${view === 'incidents' ? `<div class="workspace-layout">
  <section class="incident-queue" aria-label="Incident queue">
  <div class="queue-heading">
  <h2>Queue <span>${active}</span>
  </h2>
  <span class="pending-count">${pending} to review</span>
  </div>
  <label class="search-box">${icon('search')}<input id="search" type="search" placeholder="Find an incident" aria-label="Find an incident">
  </label>
  <div class="queue-filter">
  <button data-filter="active" class="filter active">Active</button>
  <button data-filter="all" class="filter">All incidents</button>
  </div>
  <p class="queue-scroll-hint" id="queue-scroll-hint">Scroll sideways or use Tab to explore the queue.</p>
  <div id="incident-list" aria-describedby="queue-scroll-hint">${incidentList(workspace, selected)}</div>
  <div class="queue-footer">${icon('lock')}No action runs on a suggestion alone.</div>
  </section>
  <section id="incident-detail" class="incident-sheet" aria-label="Selected incident">
  <div class="empty-state">
  <h2>Select an incident</h2>
  <p>Choose an incident to inspect its evidence.</p>
  </div>
  </section>
  </div>` : view === 'activity' ? '<section class="audit-sheet" id="audit-list"><p role="status">Loading audit history…</p></section>' : `<div id="live-region" class="live-region"><p role="status">Loading…</p></div>`}</main>
  <footer class="page-footer">
  <span>${icon('shield')}Evidence before execution</span>
  <span>${cloud ? 'SQLite-backed · private dashboard · signed-in session' : 'SQLite-backed · local session · no production access'}</span>
  </footer>
  </div>`;
}
export function incidentList(workspace: Workspace, selected: string, query = '', filter = 'active'): string {
    const incidents = workspace.incidents.filter(i => (filter === 'all' || activeIncident(i)) && `${i.title} ${workspace.monitors.find(m => m.id === i.monitorId)?.name}`.toLowerCase().includes(query.toLowerCase()));
    if (!incidents.length)
        return `<div class="queue-empty">
  <h3>${query ? 'No matches' : 'No active incidents'}</h3>
  <p>${query ? 'Try a service name or clear your search.' : workspace.mode === 'sample' ? 'All sample incidents are resolved.' : workspace.monitors.some(m => m.enabled) ? 'Monitors are running. An incident opens after repeated failed checks or a missed heartbeat.' : 'Add a monitor to begin collecting observations.'}</p>
  </div>`;
    return incidents.map(i => `<button class="incident-item ${i.id === selected ? 'selected' : ''}" data-incident="${esc(i.id)}" aria-pressed="${i.id === selected}">
  <span class="queue-meta">
  <span class="severity ${i.severity.toLowerCase()}">${i.severity}</span>
  <span>${esc(workspace.monitors.find(m => m.id === i.monitorId)?.kind.toUpperCase())}</span>
  <span>${esc(ago(i.createdAt))}</span>
  </span>
  <strong>${esc(i.title)}</strong>
  <span class="queue-bottom">
  <span>${esc(workspace.monitors.find(m => m.id === i.monitorId)?.name)}</span>
  <span>${esc(statusLabel(i.state))}</span>
  </span>
  </button>`).join('');
}
export function detail(data: IncidentDetail, workspace: Workspace, tab = 'evidence'): string {
    const { incident, monitor, observations, proposals, audit } = data;
    const latest = observations[0];
    const proposal = [...proposals].sort((a, b) => b.createdAt - a.createdAt)[0];
    const currentMonitor = workspace.monitors.find(candidate => candidate.id === incident.monitorId && candidate.revision === incident.revision && candidate.enabled) ?? null;
    const readiness = evidenceReadiness(observations, currentMonitor ?? monitor, 'incident.acknowledge', Date.now());
    const stale = latest && Date.now() - latest.at > readiness.maxAgeMs;
    const historical = !activeIncident(incident);
    const provenance = incident.provenance === 'legacy-ambiguous'
        ? 'Legacy provenance is ambiguous. Historical target and episode links were never recorded. Unassigned records below are not incident evidence.'
        : `Episode ${incident.id} · Target revision ${incident.revision}`;
    return `<div class="incident-header">
  <div class="incident-meta">
  <span class="severity ${incident.severity.toLowerCase()}">${incident.severity} ${incident.severity === 'P1' ? 'High priority' : 'Attention'}</span>
  <span class="incident-ref">${esc((monitor?.kind ?? 'unknown').toUpperCase())} check</span>
  <span class="sample-label">${incident.mode === 'sample' ? 'Sample incident' : 'Live observation'}</span>
  </div>
  <h2>${esc(incident.title)}</h2>
  <div class="incident-subline">${badge(incident.state)}<span>${esc(monitor?.name ?? 'Historical monitor')}</span>
  <span>Opened ${esc(fullDate(incident.createdAt))}</span>
  </div>
  </div>
  <div class="incident-body">
  <p class="episode-provenance">${esc(provenance)}</p>${historical ? `<p class="historical-notice">Historical incident: ${esc(statusLabel(incident.state))}. ${esc(incident.note ?? '')} No review or execution is available.</p>` : ''}<div class="signal-summary">
  <span class="signal-icon ${(latest?.outcome ?? 'unknown')}">${icon('pulse')}</span>
  <div>
  <strong>${esc(latest?.message ?? 'No observation is available.')}</strong>
  <p>${latest ? `${esc(ago(latest.at))} · ${esc(stamp(latest.at))} local time` : 'Collect an observation to establish service state.'}<span class="stale-tag" ${stale ? '' : 'hidden'}>Stale observation</span></p>
  </div>
  </div>
  <a class="jump-response" href="#suggested-response">View suggested response ${icon('arrow')}</a>
  <div class="work-columns">
  <div class="evidence-column" id="source-evidence" tabindex="-1">
  <div class="section-heading">
  <h3>What we know</h3>
  <span>${observations.length} ${observations.length === 1 ? 'observation' : 'observations'}</span>
  </div>
  <dl class="fact-grid">
  <div>
  <dt>Observed result</dt>
  <dd>${latest?.outcome === 'unknown' ? 'Unavailable' : latest?.statusCode ? `HTTP <span class="measurement">${latest.statusCode}</span>` : latest?.daysRemaining !== null && latest?.daysRemaining !== undefined ? `<span class="measurement">${latest.daysRemaining}</span> days to expiry` : latest?.outcome === 'healthy' ? 'Healthy' : 'Heartbeat overdue'}</dd>
  </div>
  <div>
  <dt>Response time</dt>
  <dd>${latest?.latencyMs !== null && latest?.latencyMs !== undefined ? `<span class="measurement">${latest.latencyMs.toLocaleString()}</span> ms` : 'Not measured'}</dd>
  </div>
  <div class="target-fact">
  <dt>Checked target</dt>
  <dd class="code-value">${esc(monitor?.target ?? 'Unrecorded in legacy data')}</dd>
  </div>
  </dl>
  <div class="uncertainty">${icon('shield')}<div>
  <strong>Root cause is unconfirmed</strong>
  <p>These checks establish a symptom. Application logs and upstream dependencies have not been inspected.</p>
  </div>
  </div>
  <div class="tabs" role="tablist" aria-label="Incident information">${[['evidence', 'Source evidence'], ['timeline', 'Timeline'], ['audit', 'Audit history']].map(([id, label]) => `<button id="tab-${id}" role="tab" aria-selected="${tab === id}" aria-controls="detail-panel" tabindex="${tab === id ? '0' : '-1'}" data-tab="${id}">${label}${id === 'evidence' ? `<span>${observations.length}</span>` : ''}</button>`).join('')}</div>
  <section id="detail-panel" role="tabpanel" aria-labelledby="tab-${tab}">${tab === 'audit' ? auditRows(audit) : tab === 'timeline' ? timeline(data) : evidenceRows(data)}</section>
  </div>
  <aside class="response-column" id="suggested-response" tabindex="-1" aria-label="Suggested response">${response(proposal, workspace, incident, currentMonitor, observations)}<a class="jump-evidence" href="#source-evidence">Back to evidence</a>
  </aside>
  </div>
  <div class="sheet-footer">${icon('lock')}Observations inform a response. Only you can authorize it.</div>
  </div>`;
}
function evidenceRows(data: IncidentDetail): string {
    const rows = data.observations;
    const unassigned = data.unassignedObservations ?? [];
    if (!rows.length)
        return `
    <div class="empty-state compact">
      <h3>No verified episode evidence</h3>
      <p>Legacy records have no recorded target revision or incident ownership.</p>
    </div>
    ${unassigned.length ? `<details class="legacy-records">
      <summary>Inspect ${unassigned.length} unassigned legacy records for this monitor</summary>
      <p>These records may belong to other targets or incidents. They are excluded from proposals.</p>
      <pre>${esc(JSON.stringify(unassigned, null, 2))}</pre>
    </details>` : ''}`;
    return `<div class="evidence-list">${rows.map((observation, index) => `
    <details class="evidence-item" ${index === 0 ? 'open' : ''}>
      <summary>
        <span class="evidence-index">${String(rows.length - index).padStart(2, '0')}</span>
        <span>
          <strong>${esc(observation.outcome === 'unknown' ? 'Check unavailable'
        : observation.statusCode ? `HTTP ${observation.statusCode}`
            : observation.daysRemaining !== null ? `TLS · ${observation.daysRemaining} days remaining`
                : observation.outcome === 'healthy' ? 'Heartbeat received' : 'Heartbeat missing')}</strong>
          <small>${esc(stamp(observation.at))} · ${observation.mode === 'sample' ? 'Synthetic fixture' : 'Live check'}</small>
        </span>
        ${badge(observation.outcome)}${icon('chevron')}
      </summary>
      <div class="evidence-content">
        <p>${esc(observation.message)}</p>
        <dl>
          <dt>Source</dt>
  <dd>${esc(observation.source)}</dd>
          <dt>Target</dt>
  <dd class="code-value">${esc(observation.target)}</dd>
          <dt>Revision</dt>
  <dd class="code-value">${esc(observation.revision)}</dd>
          <dt>Evidence ID</dt>
  <dd class="code-value">${esc(observation.id)}</dd>
        </dl>
        <details class="raw">
  <summary>Inspect recorded payload</summary>
  <pre>${esc(JSON.stringify(observation, null, 2))}</pre>
  </details>
      </div>
    </details>`).join('')}</div>`;
}
function response(proposal: Proposal | undefined, workspace: Workspace, incident: Incident, monitor: Monitor | null, observations: Observation[]): string {
    const writable = workspace.session.role === 'operator';
    const active = activeIncident(incident);
    const current = evidenceReadiness(observations, monitor, proposal?.action ?? 'incident.acknowledge', Date.now());
    const frozen = evidenceReadiness(proposal?.snapshot?.observations ?? [], monitor, proposal?.action ?? 'incident.acknowledge', Date.now());
    const ready = current.ready && frozen.ready;
    const canAssemble = writable && incident.state === 'open' && incident.provenance === 'verified';
    const heading = `<div class="response-heading">${icon('shield')}<h3>${active ? 'Suggested response' : 'Historical response'}</h3>
  </div>`;
    if (!proposal)
        return `${heading}
    <div class="response-empty">
      <p>${!active ? 'This historical incident has ended. No response is available.'
            : incident.state === 'acknowledged' ? 'Investigation is acknowledged. Monitoring continues; no automatic pause is suggested.'
                : 'Assemble a bounded response from this episode’s recorded observations.'}</p>
      ${incident.state === 'open' ? `<button class="button primary full" data-action="propose" data-id="${esc(incident.id)}" ${!canAssemble ? 'disabled' : ''}>Assemble response ${icon('arrow')}</button>` : ''}
    </div>`;
    let controls;
    if (proposal.state === 'invalidated' || !active) {
        controls = `<p class="historical-notice">${esc(proposal.invalidationReason ?? incident.note ?? 'This episode ended.')} This response cannot be reviewed or executed.</p>`;
    }
    else if (proposal.state === 'pending') {
        controls = `
      <div class="freshness-recovery" ${ready ? 'hidden' : ''}>
        <p class="freshness-warning">Approval unavailable. ${esc(!current.ready ? current.reason : frozen.reason)} ${incident.mode === 'sample' ? 'Samples do not refresh automatically. Inspect the recorded evidence; use new local fixtures to demonstrate fresh checks.' : 'Wait for a scheduled failing check, refresh evidence, then replace this response.'}</p>
        <button class="button secondary full" data-action="refresh">Refresh evidence</button>
        <button class="text-button full" data-action="propose" data-id="${esc(incident.id)}" ${!writable || !current.ready ? 'disabled' : ''}>Replace response</button>
      </div>
      <button class="button primary full" data-action="review" data-id="${esc(proposal.id)}" ${!writable || workspace.killSwitch || !ready ? 'disabled' : ''}>Review response ${icon('arrow')}</button>
      <button class="text-button full" data-action="reject" data-id="${esc(proposal.id)}" ${!writable ? 'disabled' : ''}>Reject suggestion</button>`;
    }
    else if (proposal.state === 'executed') {
        controls = `<div class="execution-success">${icon('check')}Response executed once</div>`;
    }
    else {
        const approved = proposal.state === 'approved';
        controls = `
      <p class="response-caveat">${approved ? 'Approval issued. If its browser session was lost, revoke this response before assembling another.' : 'Suggestion rejected. Assemble a fresh response when ready.'}</p>
      <button class="button secondary full" data-action="${approved ? 'reject' : 'propose'}" data-id="${esc(approved ? proposal.id : incident.id)}" ${!writable || (!approved && !canAssemble) ? 'disabled' : ''}>${approved ? 'Revoke response' : 'Assemble another response'}</button>`;
    }
    return `${heading}
    <div class="response-state">${badge(proposal.state)}<span>Deterministic</span>
  </div>
    <h4>${proposal.action === 'incident.acknowledge' ? 'Acknowledge this incident' : 'Pause this monitor briefly'}</h4>
    <p class="response-rationale">${esc(proposal.rationale)}</p>
    ${controls}
    <div class="action-scope">
      <span>Scope of change</span>
      <strong>${proposal.action === 'incident.acknowledge' ? 'Incident record only' : 'Monitor schedule only'}</strong>
      <p>${proposal.action === 'incident.acknowledge' ? 'Service keeps running. No restart, deploy or configuration change.' : 'The service keeps running. Checking resumes automatically.'}</p>
    </div>
    <div class="response-evidence">${icon('book')}Frozen snapshot: ${proposal.evidenceIds.length} episode observations</div>
    ${active && ['pending', 'approved'].includes(proposal.state) ? `<p class="freshness-policy">Approval requires a failing check within ${Math.floor(current.maxAgeMs / 60000)} min. Unknown results cannot authorize this action.</p>` : ''}
    <details class="arguments">
      <summary>Exact action &amp; arguments</summary>
      <code>${esc(proposal.action)}</code>
  <pre>${esc(JSON.stringify(proposal.args, null, 2))}</pre>
    </details>
    ${proposal.state === 'executed' ? '<p class="approval-footnote">Execution recorded · approval consumed</p>' : proposal.state === 'rejected' ? '<p class="approval-footnote">Rejected · no action executed</p>' : active ? `<p class="approval-footnote">${!writable ? 'Read-only session. Open an operator session to act.' : workspace.killSwitch ? 'Execution is stopped by the kill switch.' : 'Human approval · at most 5 min · single use'}</p>` : '<p class="approval-footnote">Historical record · execution unavailable</p>'}`;
}
export function auditRows(entries: AuditEntry[]): string {
    if (!entries.length)
        return '<div class="empty-state compact"><h3>No audit events yet</h3><p>Decisions and actions will appear here.</p></div>';
    return `<ol class="audit-list">${entries.map(e => `<li>
  <span class="audit-marker">${icon(e.kind.includes('denied') || e.kind.includes('rejected') ? 'stop' : e.kind.includes('executed') ? 'check' : 'history')}</span>
  <div>
  <strong>${esc(e.kind.replaceAll('.', ' '))}</strong>
  <p>${esc(e.detail)}</p>
  <small>${esc(fullDate(e.at))} · ${esc(e.actor)} · #${e.sequence}</small>
  </div>
  </li>`).join('')}</ol>`;
}
function timeline(data: IncidentDetail): string {
    return `<ol class="timeline">${[...data.observations].reverse().map(o => `<li>
  <time>${esc(stamp(o.at))}</time>
  <span class="timeline-dot ${o.outcome}">
  </span>
  <div>
  <strong>${o.outcome === 'healthy' ? 'Healthy observation' : o.outcome === 'unknown' ? 'Check unavailable' : 'Failure observed'}</strong>
  <p>${esc(o.message)}</p>
  </div>
  </li>`).join('')}</ol>`;
}
export function login(deployment: Deployment = 'local', error = ''): string {
    if (deployment === 'cloud')
        return `<main class="login">
  <div class="login-brand">${icon('pulse')}Sentinel</div>
  <div class="login-content">
  <span class="login-seal">${icon('lock')}</span>
  <h1>Sign in to<br>Sentinel.</h1>
  <p>Private monitoring dashboard. Access is limited to named accounts.</p>
  <form id="login-form" class="local-access login-form" method="post" action="#" novalidate>
  <div class="field"><label for="login-user">Username</label><input id="login-user" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="40"></div>
  <div class="field"><label for="login-pass">Password</label><input id="login-pass" name="password" type="password" autocomplete="current-password" required maxlength="256"></div>
  <p id="login-error" class="form-error" role="alert">${esc(error)}</p>
  <button class="button primary full" type="submit" data-key="signin">Sign in ${icon('arrow')}</button>
  </form>
  <small>Evidence-bound approvals · every action is recorded</small>
  </div>
  </main>`;
    return `<main class="login">
  <div class="login-brand">${icon('pulse')}Sentinel</div>
  <div class="login-content">
  <span class="login-seal">${icon('shield')}</span>
  <h1>A clear view.<br>A deliberate response.</h1>
  <p>Inspect an incident, trace its evidence and approve exactly what happens next.</p>
  <div class="local-access">
  <strong>Open a local demonstration session</strong>
  <p>No production credentials. Sample incidents are synthetic. This role selector exists only in a loopback-only local demo and is not available in a cloud deployment.</p>
  <button class="button primary full" data-action="login" data-role="operator">Open operator workspace ${icon('arrow')}</button>
  <button class="button secondary full" data-action="login" data-role="viewer">Explore read-only</button>
  </div>
  <small>Local-first monitoring · evidence-bound approvals</small>
  </div>
  </main>`;
}
