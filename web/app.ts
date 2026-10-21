import { activeIncident } from '../src/types.js';
import type { Workspace, IncidentDetail, Proposal, AuditEntry, Mode } from '../src/types.js';
import { shell, detail, incidentList, login, auditRows } from './views.js';
import { evidenceReadiness } from '../src/freshness.js';
import { esc, icon, ago } from './dom.js';
const app = document.querySelector<HTMLDivElement>('#app')!;
const dialog = document.querySelector<HTMLDialogElement>('#approval')!;
const notice = document.querySelector<HTMLDivElement>('#notice')!;
let workspace: Workspace | undefined, current: IncidentDetail | undefined;
let selected = '', view = 'incidents', mode: Mode = 'sample', tab = 'evidence', filter = 'active', query = '';
let requestVersion = 0, pending: Proposal | undefined, returnFocus: HTMLElement | null = null, busy = false;
class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); }
}
async function api<T>(path: string, data?: unknown, method = 'POST'): Promise<T> {
    const response = await fetch(path, data === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const body = await response.json() as T & {
        error?: string;
    };
    if (!response.ok)
        throw new ApiError(response.status, body.error ?? 'Request failed. Try again.');
    return body;
}
function announce(message: string, error = false): void {
    notice.textContent = message;
    notice.className = `notice visible${error ? ' error-notice' : ''}`;
    setTimeout(() => { if (notice.textContent === message)
        notice.classList.remove('visible'); }, 6500);
}
function showError(error: unknown): void {
    const message = error instanceof Error ? error.message : 'Something went wrong. Refresh to try again.';
    if (error instanceof ApiError && error.status === 401) {
        workspace = undefined;
        app.innerHTML = login();
    }
    announce(message, true);
}
async function load(): Promise<void> {
    workspace = await api<Workspace>(`/api/workspace?mode=${mode}`);
    if (!workspace.incidents.some(i => i.id === selected))
        selected = workspace.incidents.find(i => activeIncident(i))?.id ?? '';
    app.innerHTML = shell(workspace, selected, view);
    const modeSelect = document.querySelector<HTMLSelectElement>('#mode');
    if (modeSelect)
        modeSelect.value = mode;
    if (view === 'incidents') {
        renderQueue();
        if (selected)
            await selectIncident(selected);
    }
    if (view === 'activity') {
        const audit = await api<{
            entries: AuditEntry[];
        }>('/api/audit');
        document.querySelector('#audit-list')!.innerHTML = `<div class="section-heading">
  <h2>Decision &amp; execution history</h2>
  <span>Latest ${audit.entries.length} events</span>
  </div>${auditRows(audit.entries)}`;
    }
}
function renderQueue(): void {
    if (!workspace)
        return;
    const list = document.querySelector('#incident-list');
    if (list)
        list.innerHTML = incidentList(workspace, selected, query, filter);
    document.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach(button => button.classList.toggle('active', button.dataset.filter === filter));
    const search = document.querySelector<HTMLInputElement>('#search');
    if (search && search.value !== query)
        search.value = query;
}
async function selectIncident(id: string): Promise<void> {
    selected = id;
    renderQueue();
    const version = ++requestVersion;
    const panel = document.querySelector<HTMLElement>('#incident-detail');
    if (panel) {
        panel.setAttribute('aria-busy', 'true');
        panel.innerHTML = '<div class="empty-state"><p role="status">Loading recorded evidence…</p></div>';
    }
    const data = await api<IncidentDetail>(`/api/incidents/${encodeURIComponent(id)}`);
    if (version !== requestVersion || !workspace)
        return;
    current = data;
    renderDetail();
}
function renderDetail(): void {
    const panel = document.querySelector<HTMLElement>('#incident-detail');
    if (panel && current && workspace) {
        panel.innerHTML = detail(current, workspace, tab);
        panel.removeAttribute('aria-busy');
    }
}
app.addEventListener('input', event => {
    if ((event.target as HTMLElement).id === 'search') {
        query = (event.target as HTMLInputElement).value;
        renderQueue();
    }
});
app.addEventListener('change', event => {
    if ((event.target as HTMLElement).id === 'mode') {
        mode = (event.target as HTMLSelectElement).value as Mode;
        selected = '';
        current = undefined;
        query = '';
        void load().catch(showError);
    }
});
app.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    if (target.matches('[role=tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role=tab]')];
        const index = tabs.indexOf(target as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        const button = tabs[next];
        tab = button?.dataset.tab ?? 'evidence';
        renderDetail();
        document.querySelector<HTMLElement>(`#tab-${tab}`)?.focus();
    }
});
app.addEventListener('click', async (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button || button.disabled || busy)
        return;
    try {
        if (button.dataset.view) {
            view = button.dataset.view;
            await load();
            return;
        }
        if (button.dataset.incident) {
            tab = 'evidence';
            await selectIncident(button.dataset.incident);
            return;
        }
        if (button.dataset.tab) {
            tab = button.dataset.tab;
            renderDetail();
            document.querySelector<HTMLElement>(`#tab-${tab}`)?.focus();
            return;
        }
        if (button.dataset.filter) {
            filter = button.dataset.filter;
            renderQueue();
            return;
        }
        const action = button.dataset.action;
        if (action === 'review') {
            pending = current?.proposals.find(p => p.id === button.dataset.id);
            if (!pending || pending.state !== 'pending' || !current || !activeIncident(current.incident))
                return;
            returnFocus = button;
            const snapshot = pending.snapshot;
            document.querySelector('#approval-content')!.innerHTML = `
        <div class="approval-binding">
          <strong>${pending.action === 'incident.acknowledge' ? 'Acknowledge this incident' : 'Pause this monitor'}</strong>
          <code>${esc(pending.action)}</code>
          <pre>${esc(JSON.stringify(pending.args, null, 2))}</pre>
          <p>${esc(pending.rationale)}</p>
          <p>${esc(pending.uncertainty)}</p>
        </div>
        <div class="review-evidence">
          <h3>Evidence included in this approval</h3>
          <p class="code-value">${esc(snapshot?.monitor.target ?? 'Unverified target')}</p>
          <p>${esc(snapshot?.observations.length ?? 0)} observations from this episode. Current failing evidence is required again at execution.</p>
          <ol>${snapshot?.observations.map(observation => `<li>
            <strong>${esc(observation.message)}</strong>
            <span>${esc(new Date(observation.at).toLocaleString())} · ${esc(observation.outcome)}</span>
            <small class="code-value">${esc(observation.id)}</small>
          </li>`).join('') ?? ''}</ol>
          <details>
  <summary>Inspect bound revision and context digest</summary>
            <p class="code-value">${esc(snapshot?.revision)}</p>
            <p class="code-value">${esc(pending.contextDigest)}</p>
          </details>
        </div>
        <p class="dialog-warning">${icon('shield')}This changes ${pending.action === 'incident.acknowledge' ? 'the incident record only. It does not restart the service.' : 'the monitor schedule only. It does not change the service.'}</p>`;
            document.querySelector('#approval-error')!.textContent = '';
            document.querySelector<HTMLButtonElement>('#confirm-approval')!.disabled = false;
            dialog.showModal();
            document.querySelector<HTMLElement>('.dialog-body')!.scrollTop = 0;
            document.querySelector<HTMLButtonElement>('#cancel-approval')!.focus({ preventScroll: true });
            return;
        }
        busy = true;
        button.setAttribute('aria-busy', 'true');
        if (action === 'login') {
            await api('/api/session', { role: button.dataset.role });
            await load();
        }
        else if (action === 'signout') {
            await api('/api/session', {}, 'DELETE');
            workspace = undefined;
            current = undefined;
            app.innerHTML = login();
        }
        else if (action === 'refresh') {
            await load();
            announce('Workspace refreshed from the local store.');
        }
        else if (action === 'kill') {
            await api('/api/controls', { enabled: !workspace?.killSwitch });
            await load();
            announce(workspace?.killSwitch ? 'Execution stopped. Monitoring continues.' : 'Execution restored. Human approval is still required.');
        }
        else if (action === 'propose') {
            await api('/api/proposals', { incidentId: button.dataset.id });
            await load();
            announce('Response assembled from recorded observations. Review before approving.');
        }
        else if (action === 'reject') {
            await api(`/api/proposals/${button.dataset.id}/reject`, {});
            await load();
            announce('Suggestion rejected. No action executed.');
        }
    }
    catch (error) {
        showError(error);
    }
    finally {
        busy = false;
        button.removeAttribute('aria-busy');
    }
});
document.querySelector('#cancel-approval')!.addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => { pending = undefined; returnFocus?.focus(); });
dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab')
        return;
    const buttons = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), summary, a[href], [tabindex="0"]')].filter(element => element.getClientRects().length > 0);
    const first = buttons[0], last = buttons.at(-1);
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
    }
    else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
    }
});
document.querySelector<HTMLButtonElement>('#confirm-approval')!.addEventListener('click', async (event) => {
    if (!pending || busy)
        return;
    busy = true;
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    button.textContent = 'Applying approved response…';
    try {
        const approval = await api<{
            token: string;
        }>(`/api/proposals/${pending.id}/approve`, { reviewDigest: pending.contextDigest });
        await api(`/api/proposals/${pending.id}/execute`, { action: pending.action, args: pending.args, token: approval.token });
        dialog.close();
        await load();
        announce('Approved response executed once. The audit history records your decision.');
        document.querySelector<HTMLElement>('#tab-audit')?.focus();
    }
    catch (error) {
        document.querySelector('#approval-error')!.textContent = error instanceof Error ? error.message : 'Execution failed. Review the audit history.';
        await load().catch(showError);
    }
    finally {
        busy = false;
        button.disabled = false;
        button.textContent = 'Approve and execute';
    }
});
api<{
    session: unknown;
}>('/api/session').then(result => {
    if (!result.session) {
        app.innerHTML = login();
        return;
    }
    return load();
}).catch(error => {
    if (error instanceof ApiError && error.status === 401)
        app.innerHTML = login();
    else {
        app.innerHTML = `<main class="initial">
  <h1>Workspace unavailable</h1>
  <p>Sentinel could not reach the local API. Confirm that the server is running, then reload.</p>
  <button class="button secondary" data-action="refresh">Try again</button>
  </main>`;
        showError(error);
    }
});

// Advance displayed age without fetching new data, rerendering the page or moving focus.
setInterval(() => {
    if (!current || !workspace) return;
    const monitor = workspace.monitors.find(candidate => candidate.id === current!.incident.monitorId && candidate.revision === current!.incident.revision && candidate.enabled) ?? null;
    const proposal = current.proposals.filter(candidate => candidate.state === 'pending').sort((a, b) => b.createdAt - a.createdAt)[0];
    const latest = current.observations[0];
    const age = document.querySelector('#latest-age');
    if (age && latest) age.textContent = ago(latest.at);
    const stale = document.querySelector<HTMLElement>('.stale-tag');
    const currentReadiness = evidenceReadiness(current.observations, monitor, proposal?.action ?? 'incident.acknowledge', Date.now());
    if (stale && latest) stale.hidden = Date.now() - latest.at <= currentReadiness.maxAgeMs;
    if (!proposal || !activeIncident(current.incident)) return;
    const frozen = evidenceReadiness(proposal.snapshot?.observations ?? [], monitor, proposal.action, Date.now());
    const ready = currentReadiness.ready && frozen.ready;
    const review = document.querySelector<HTMLButtonElement>('[data-action="review"]');
    if (review) review.disabled = !ready || workspace.killSwitch || workspace.session.role !== 'operator';
    const recovery = document.querySelector<HTMLElement>('.freshness-recovery');
    if (recovery) recovery.hidden = ready;
    const warning = document.querySelector('.freshness-warning');
    if (warning && !ready) warning.textContent = `Approval unavailable. ${!currentReadiness.ready ? currentReadiness.reason : frozen.reason} ${current.incident.mode === 'sample' ? 'Samples do not refresh automatically.' : 'Wait for a scheduled failing check, refresh evidence, then replace this response.'}`;
    const replace = document.querySelector<HTMLButtonElement>('.freshness-recovery [data-action="propose"]');
    if (replace) replace.disabled = !currentReadiness.ready || workspace.session.role !== 'operator';
    if (dialog.open && !ready) {
        document.querySelector('#approval-error')!.textContent = 'Evidence is no longer current. Cancel, refresh evidence and review a fresh response.';
        document.querySelector<HTMLButtonElement>('#confirm-approval')!.disabled = true;
    }
}, 15_000);
