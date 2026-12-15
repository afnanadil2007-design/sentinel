import { activeIncident } from '../src/types.js';
import type { Workspace, IncidentDetail, Proposal, AuditEntry, Mode, Overview, Monitor } from '../src/types.js';
import { shell, detail, incidentList, login, auditRows, type Deployment } from './views.js';
import { overviewView, monitorsView, monitorDetailView, notificationsView, monitorForm, readMonitorForm, secretView, type MonitorDetailData, type NotificationData, type ViewCtx } from './live.js';
import { evidenceReadiness } from '../src/freshness.js';
import { esc, icon, ago } from './dom.js';
const app = document.querySelector<HTMLDivElement>('#app')!;
const dialog = document.querySelector<HTMLDialogElement>('#approval')!;
const notice = document.querySelector<HTMLDivElement>('#notice')!;
let workspace: Workspace | undefined, current: IncidentDetail | undefined;
let selected = '', view = 'overview', mode: Mode = 'sample', tab = 'evidence', filter = 'active', query = '';
let requestVersion = 0, pending: Proposal | undefined, returnFocus: HTMLElement | null = null, busy = false;
let deployment: Deployment = 'local', username = '';
let overview: Overview | undefined, monitorId = '', monitorData: MonitorDetailData | undefined, notifications: NotificationData | undefined;
let auditNext: number | null = null, skew = 0, lastHtml = '', staleSince: number | null = null;
let editing: Monitor | null = null, needsConfirm = false, secretToken = '', confirmRun: (() => Promise<void>) | null = null, dialogReturn: HTMLElement | null = null;
const monitorDialog = document.querySelector<HTMLDialogElement>('#monitor-dialog')!;
const secretDialog = document.querySelector<HTMLDialogElement>('#secret-dialog')!;
const confirmDialog = document.querySelector<HTMLDialogElement>('#confirm-dialog')!;
const LIVE_VIEWS = ['overview', 'monitors', 'notifications'];
class ApiError extends Error {
    constructor(public status: number, message: string, public details?: { needsConfirmation?: boolean; supersedes?: string[] }) { super(message); }
}
async function api<T>(path: string, data?: unknown, method = 'POST'): Promise<T> {
    const response = await fetch(path, data === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const body = await response.json().catch(() => ({})) as T & {
        error?: string;
        details?: ApiError['details'];
    };
    if (!response.ok)
        throw new ApiError(response.status, body.error ?? 'Request failed. Try again.', body.details);
    return body;
}
const serverNow = () => Date.now() + skew;
const viewCtx = (): ViewCtx => ({ deployment, role: workspace?.session.role ?? 'viewer', mode, now: serverNow() });
const sessionName = (id: string) => id.replace(/^user:/, '');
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
        app.innerHTML = login(deployment);
    }
    announce(message, true);
}
async function load(): Promise<void> {
    const fetched = await api<Workspace & { deployment?: Deployment }>(`/api/workspace?mode=${mode}`);
    workspace = fetched;
    deployment = fetched.deployment ?? deployment;
    username = deployment === 'cloud' ? sessionName(fetched.session.id) : '';
    if (!workspace.incidents.some(i => i.id === selected))
        selected = workspace.incidents.find(i => activeIncident(i))?.id ?? '';
    lastHtml = '';
    app.innerHTML = shell(workspace, selected, view === 'monitors' || LIVE_VIEWS.includes(view) || view === 'incidents' || view === 'activity' ? view : 'overview', deployment, username);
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
            next: number | null;
        }>('/api/audit');
        auditNext = audit.next;
        document.querySelector('#audit-list')!.innerHTML = `<div class="section-heading">
  <h2>Decision &amp; execution history</h2>
  <span id="audit-count">Latest ${audit.entries.length} events</span>
  </div><div id="audit-entries">${auditRows(audit.entries)}</div>${auditNext ? '<button class="button secondary small" data-action="audit-more" data-key="audit-more">Load older events</button>' : ''}`;
    }
    if (LIVE_VIEWS.includes(view))
        await renderLive();
}
async function liveHtml(): Promise<string> {
    if (view === 'notifications') {
        notifications = await api<NotificationData>('/api/notifications');
        return notificationsView(notifications, viewCtx());
    }
    overview = await api<Overview>(`/api/overview?mode=${mode}`);
    skew = overview.at - Date.now();
    if (view === 'monitors' && monitorId) {
        try {
            monitorData = await api<MonitorDetailData>(`/api/monitors/${encodeURIComponent(monitorId)}?mode=${mode}`);
            return monitorDetailView(monitorData, overview, viewCtx());
        }
        catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) throw error;
            monitorId = '';
            monitorData = undefined;
        }
    }
    if (view === 'monitors')
        return monitorsView(overview, (workspace?.monitors ?? []).filter(m => m.archived), viewCtx());
    return overviewView(overview, viewCtx());
}
/** Replace the live region without losing keyboard focus or the user's open/closed disclosure choices. */
function paint(html: string): void {
    const region = document.querySelector<HTMLElement>('#live-region');
    if (!region || html === lastHtml) return;
    const active = document.activeElement as HTMLElement | null;
    const key = active && region.contains(active) ? (active.dataset.key ?? active.id) : '';
    const disclosure = new Map([...region.querySelectorAll<HTMLDetailsElement>('details')].map(d => [d.querySelector('summary')?.textContent ?? '', d.open]));
    region.innerHTML = html;
    lastHtml = html;
    region.querySelectorAll<HTMLDetailsElement>('details').forEach(d => { const was = disclosure.get(d.querySelector('summary')?.textContent ?? ''); if (was !== undefined) d.open = was; });
    if (key) region.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"], #${CSS.escape(key)}`)?.focus({ preventScroll: true });
}
async function renderLive(): Promise<void> {
    paint(await liveHtml());
    staleSince = null;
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
        monitorId = '';
        monitorData = undefined;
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
            monitorId = '';
            await load();
            focusHeading();
            return;
        }
        if (button.dataset.incidentOpen) {
            view = 'incidents';
            selected = button.dataset.incidentOpen;
            await load();
            focusHeading();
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
        if (await liveAction(button, action)) return;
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
          </li>`).join('') ?? ''}</ol>
          <details>
  <summary>Technical details: revision, evidence IDs and context digest</summary>
            <p class="code-value">Revision ${esc(snapshot?.revision)}</p>
            <p class="code-value">Digest ${esc(pending.contextDigest)}</p>
            <ul class="plain-list">${snapshot?.observations.map(observation => `<li class="code-value">${esc(observation.id)}</li>`).join('') ?? ''}</ul>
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
            overview = undefined;
            monitorData = undefined;
            app.innerHTML = login(deployment);
        }
        else if (action === 'refresh') {
            await load();
            announce('Workspace refreshed from the store.');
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
    deployment?: Deployment;
}>('/api/session').then(result => {
    deployment = result.deployment ?? 'local';
    // A cloud deployment holds live data only: there is no sample workspace to switch to.
    if (deployment === 'cloud') mode = 'configured';
    if (!result.session) {
        app.innerHTML = login(deployment);
        return;
    }
    return load();
}).catch(error => {
    if (error instanceof ApiError && error.status === 401)
        app.innerHTML = login(deployment);
    else {
        app.innerHTML = `<main class="initial">
  <h1>Workspace unavailable</h1>
  <p>Sentinel could not reach its API. Confirm that the server is running, then reload.</p>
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


// ---- Live monitoring: overview, monitors, notifications ------------------------------------------------------
function focusHeading(): void {
    document.querySelector<HTMLElement>('#page-title')?.focus({ preventScroll: true });
}
function openDialog(target: HTMLDialogElement, from: HTMLElement | null): void {
    dialogReturn = from;
    target.showModal();
}
function restoreFocus(): void {
    const target = dialogReturn && document.contains(dialogReturn) ? dialogReturn : document.querySelector<HTMLElement>('#page-title');
    dialogReturn = null;
    target?.focus({ preventScroll: true });
}
function toggleKind(kind: string): void {
    monitorDialog.querySelectorAll<HTMLFieldSetElement>('[data-kind-group]').forEach(group => {
        const on = group.dataset.kindGroup === kind;
        group.hidden = !on;
        group.disabled = !on;
    });
}
function openMonitorForm(existing: Monitor | null, from: HTMLElement | null): void {
    editing = existing;
    needsConfirm = false;
    document.querySelector('#monitor-title')!.textContent = existing ? `Edit ${existing.name}` : 'Add monitor';
    document.querySelector('#monitor-fields')!.innerHTML = monitorForm(existing);
    document.querySelector('#monitor-error')!.textContent = '';
    const warning = document.querySelector<HTMLElement>('#monitor-warning')!;
    warning.hidden = true;
    document.querySelector<HTMLButtonElement>('#save-monitor')!.textContent = existing ? 'Save changes' : 'Create monitor';
    openDialog(monitorDialog, from);
    document.querySelector<HTMLElement>('#m-name')?.focus({ preventScroll: true });
}
function showSecret(name: string, id: string, token: string, reason: 'created' | 'rotated', from: HTMLElement | null): void {
    secretToken = token;
    document.querySelector('#secret-content')!.innerHTML = secretView({ id, name }, token, reason);
    openDialog(secretDialog, from);
    document.querySelector<HTMLElement>('[data-action="copy-secret"]')?.focus({ preventScroll: true });
}
function ask(title: string, body: string, label: string, danger: boolean, from: HTMLElement | null, run: () => Promise<void>): void {
    document.querySelector('#confirm-title')!.textContent = title;
    document.querySelector('#confirm-body')!.innerHTML = body;
    document.querySelector('#confirm-error')!.textContent = '';
    const accept = document.querySelector<HTMLButtonElement>('#accept-confirm')!;
    accept.textContent = label;
    accept.className = `button ${danger ? 'primary danger-fill' : 'primary'}`;
    accept.disabled = false;
    confirmRun = run;
    openDialog(confirmDialog, from);
    document.querySelector<HTMLElement>('#cancel-confirm')!.focus({ preventScroll: true });
}
/** Returns true when the click was a live-monitoring action. */
async function liveAction(button: HTMLButtonElement, action: string | undefined): Promise<boolean> {
    const id = button.dataset.id ?? '';
    const name = monitorData?.monitor.name ?? 'this monitor';
    switch (action) {
        case 'open-monitor':
            view = 'monitors';
            monitorId = id;
            await load();
            focusHeading();
            return true;
        case 'back-monitors':
            monitorId = '';
            monitorData = undefined;
            await load();
            document.querySelector<HTMLElement>('[data-action="open-monitor"]')?.focus({ preventScroll: true });
            return true;
        case 'add-monitor':
            openMonitorForm(null, button);
            return true;
        case 'edit-monitor':
            if (monitorData) openMonitorForm(monitorData.monitor, button);
            return true;
        case 'archive-monitor':
            ask(`Archive ${name}?`, `<p>It stops running and any heartbeat token is revoked. History and incident evidence stay readable. An open incident ends without claiming a recovery, and pending responses are invalidated.</p><p>Archived monitors cannot be restored. Create a new monitor to continue.</p>`, 'Archive monitor', true, button, async () => {
                await api(`/api/monitors/${encodeURIComponent(id)}/archive`, { confirm: true });
                monitorId = '';
                monitorData = undefined;
                await load();
                announce(`${name} archived. Its history is still readable.`);
            });
            return true;
        case 'takeover-monitor':
            ask(`Take over ${name}?`, `<p>This monitor currently comes from the configuration file. After you take it over it is managed in this interface, and the file will never edit, disable or remove it.</p><p>The file entry is ignored from then on and the skipped change is recorded in the audit log.</p>`, 'Take over', false, button, async () => {
                await api(`/api/monitors/${encodeURIComponent(id)}/take-over`, {});
                await load();
                announce(`${name} is now managed in the interface.`);
            });
            return true;
        case 'rotate-token':
            ask('Issue a new token?', `<p>The current token stops working immediately. Update the job with the new token first, or its next signal is refused and this monitor goes overdue.</p>`, 'Issue new token', false, button, async () => {
                const result = await api<{ credential: string }>(`/api/monitors/${encodeURIComponent(id)}/heartbeat/rotate`, {});
                confirmDialog.close();
                await load();
                showSecret(name, id, result.credential, 'rotated', document.querySelector<HTMLElement>('[data-key="rotate"]'));
            });
            return true;
        case 'revoke-token':
            ask('Revoke the token?', `<p>Signals from the job will be refused with 401 and the monitor goes overdue once its deadline passes. Rotate later to issue a new token.</p>`, 'Revoke token', true, button, async () => {
                await api(`/api/monitors/${encodeURIComponent(id)}/heartbeat/revoke`, {});
                await load();
                announce('Token revoked. The job can no longer report.');
            });
            return true;
        case 'copy-secret': {
            const status = document.querySelector('#copy-status');
            try {
                await navigator.clipboard.writeText(secretToken);
                if (status) status.textContent = 'Copied to the clipboard.';
            }
            catch {
                if (status) status.textContent = 'Copy was blocked. Select the token above and copy it manually.';
                document.querySelector<HTMLElement>('#secret-value')?.focus();
            }
            return true;
        }
        case 'pause-monitor':
        case 'resume-monitor':
            busy = true;
            button.setAttribute('aria-busy', 'true');
            try {
                await api(`/api/monitors/${encodeURIComponent(id)}/${action === 'pause-monitor' ? 'pause' : 'resume'}`, {});
                await load();
                announce(action === 'pause-monitor' ? `${name} paused. No checks run until you resume.` : `${name} resumed. It starts from Unknown until its first result.`);
                document.querySelector<HTMLElement>('[data-key="pause"]')?.focus({ preventScroll: true });
            }
            finally {
                busy = false;
                button.removeAttribute('aria-busy');
            }
            return true;
        case 'notif-toggle':
        case 'notif-test':
            busy = true;
            button.setAttribute('aria-busy', 'true');
            try {
                if (action === 'notif-toggle') {
                    const enabled = button.dataset.enabled === 'true';
                    await api('/api/notifications/enabled', { enabled });
                    announce(enabled ? 'Alerts resumed. Held events are sent now.' : 'Alerts paused. Events are held, not lost.');
                }
                else {
                    await api('/api/notifications/test', {});
                    announce('Test message queued. The delivery list shows whether Telegram accepted it.');
                }
                await renderLive();
                document.querySelector<HTMLElement>(`[data-key="${action === 'notif-toggle' ? 'toggle' : 'test'}"]`)?.focus({ preventScroll: true });
            }
            finally {
                busy = false;
                button.removeAttribute('aria-busy');
            }
            return true;
        case 'audit-more': {
            if (!auditNext) return true;
            busy = true;
            try {
                const more = await api<{ entries: AuditEntry[]; next: number | null }>(`/api/audit?before=${auditNext}`);
                auditNext = more.next;
                const list = document.querySelector('#audit-entries');
                const before = list?.querySelectorAll('li').length ?? 0;
                list?.insertAdjacentHTML('beforeend', auditRows(more.entries));
                // Merge the new list into the first one so there is a single ordered list.
                const lists = list?.querySelectorAll('ol') ?? [];
                if (lists.length > 1) { const first = lists[0]!; lists.forEach((extra, index) => { if (index) { first.append(...extra.children); extra.remove(); } }); }
                document.querySelector('#audit-count')!.textContent = `Showing ${(list?.querySelectorAll('li').length ?? before)} events`;
                if (!auditNext) button.remove();
                (list?.querySelectorAll('li')[before]?.querySelector('strong'))?.setAttribute('tabindex', '-1');
                (list?.querySelectorAll('li')[before]?.querySelector('strong') as HTMLElement | null)?.focus({ preventScroll: false });
            }
            finally {
                busy = false;
            }
            return true;
        }
        default:
            return false;
    }
}
monitorDialog.addEventListener('change', event => {
    const target = event.target as HTMLInputElement;
    if (target.name === 'kind') toggleKind(target.value);
});
monitorDialog.addEventListener('close', restoreFocus);
secretDialog.addEventListener('close', () => { secretToken = ''; document.querySelector('#secret-content')!.innerHTML = ''; restoreFocus(); });
confirmDialog.addEventListener('close', () => { confirmRun = null; restoreFocus(); });
document.querySelector('#cancel-monitor')!.addEventListener('click', () => monitorDialog.close());
document.querySelector('#close-secret')!.addEventListener('click', () => secretDialog.close());
document.querySelector('#cancel-confirm')!.addEventListener('click', () => confirmDialog.close());
document.querySelector('#accept-confirm')!.addEventListener('click', async event => {
    const button = event.currentTarget as HTMLButtonElement;
    if (!confirmRun || button.disabled) return;
    button.disabled = true;
    try {
        const run = confirmRun;
        await run();
        if (confirmDialog.open) confirmDialog.close();
    }
    catch (error) {
        document.querySelector('#confirm-error')!.textContent = error instanceof Error ? error.message : 'That did not work. Try again.';
        button.disabled = false;
        if (error instanceof ApiError && error.status === 401) { confirmDialog.close(); showError(error); }
    }
});
document.querySelector<HTMLFormElement>('#monitor-form')!.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const error = document.querySelector('#monitor-error')!;
    const save = document.querySelector<HTMLButtonElement>('#save-monitor')!;
    if (!form.checkValidity()) { form.reportValidity(); return; }
    if (save.disabled) return;
    save.disabled = true;
    error.textContent = '';
    try {
        const body = readMonitorForm(form, editing);
        if (editing) {
            await api(`/api/monitors/${encodeURIComponent(editing.id)}/update`, { ...body, confirm: needsConfirm });
            monitorDialog.close();
            await load();
            announce('Changes saved.');
        }
        else {
            const created = await api<{ monitor: Monitor; credential: string | null }>('/api/monitors', body);
            monitorDialog.close();
            view = 'monitors';
            monitorId = created.monitor.id;
            await load();
            focusHeading();
            if (created.credential) showSecret(created.monitor.name, created.monitor.id, created.credential, 'created', document.querySelector<HTMLElement>('#page-title'));
            else announce(`${created.monitor.name} added. It shows Unknown until its first check.`);
        }
    }
    catch (caught) {
        if (caught instanceof ApiError && caught.details?.needsConfirmation) {
            needsConfirm = true;
            const warning = document.querySelector<HTMLElement>('#monitor-warning')!;
            warning.hidden = false;
            warning.textContent = `${caught.message} Saving again confirms this.`;
            save.textContent = 'Confirm and save';
        }
        else {
            error.textContent = caught instanceof Error ? caught.message : 'Could not save. Try again.';
            if (caught instanceof ApiError && caught.status === 401) { monitorDialog.close(); showError(caught); }
        }
    }
    finally {
        save.disabled = false;
    }
});
app.addEventListener('submit', async event => {
    const form = event.target as HTMLFormElement;
    if (form.id !== 'login-form') return;
    event.preventDefault();
    const user = form.querySelector<HTMLInputElement>('[name=username]')!;
    const pass = form.querySelector<HTMLInputElement>('[name=password]')!;
    const error = form.querySelector<HTMLElement>('#login-error')!;
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    if (!user.value.trim() || !pass.value) { error.textContent = 'Enter your username and password.'; (user.value ? pass : user).focus(); return; }
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    error.textContent = '';
    try {
        await api('/api/login', { username: user.value.trim(), password: pass.value });
        pass.value = '';
        mode = 'configured';
        view = 'overview';
        await load();
        focusHeading();
    }
    catch (caught) {
        pass.value = '';
        error.textContent = caught instanceof ApiError && caught.status === 429 ? caught.message : caught instanceof ApiError && caught.status === 401 ? 'Invalid username or password.' : 'Could not sign in. Try again.';
        pass.focus();
    }
    finally {
        submit.disabled = false;
        submit.removeAttribute('aria-busy');
    }
});
// Poll live views. Never while a dialog is open or the tab is hidden; a failure is shown, not hidden.
setInterval(async () => {
    if (!workspace || busy || !LIVE_VIEWS.includes(view) || document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) return;
    try {
        await renderLive();
    }
    catch (error) {
        if (error instanceof ApiError && error.status === 401) { showError(error); return; }
        staleSince ??= Date.now();
        const region = document.querySelector<HTMLElement>('#live-region');
        if (region && !region.querySelector('.stale-banner')) region.insertAdjacentHTML('afterbegin', `<p class="chip bad stale-banner" role="status">${icon('stop')}Connection lost. These figures are from ${esc(new Date(staleSince).toLocaleTimeString())} and may be out of date. Retrying…</p>`);
    }
}, 10_000);
