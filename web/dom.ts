export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const paths: Record<string, string> = {
    pulse: '<path d="M3 12h5l3-8 4 16 3-8h3"/>', inbox: '<path d="M4 4h16v16H4zM4 13h5l2 3h2l2-3h5"/>',
    monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4M6 11h3l2-4 3 7 2-3h2"/>',
    history: '<path d="M3 11a9 9 0 1 1 3 8M3 4v7h7m2-4v5l3 2"/>', shield: '<path d="M12 3l8 4v5c0 5-8 9-8 9S4 17 4 12V7zM9 12l2 2 4-5"/>',
    arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>', refresh: '<path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
    chevron: '<path d="m9 5 7 7-7 7"/>', search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
    check: '<path d="m5 12 4 4L19 6"/>', lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/>',
    stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>', book: '<path d="M3 4h7l2 2 2-2h7v16h-7l-2 1-2-1H3zM12 6v15"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>', bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4zM10 21h4"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
};
export const icon = (name: string, cls = '') => `<svg class="icon ${cls}" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.pulse}</svg>`;
export const stamp = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const fullDate = (at: number) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
export function ago(at: number | null, now = Date.now()): string {
    if (!at)
        return 'Not checked';
    const minutes = Math.max(0, Math.floor((now - at) / 60000));
    return minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
}
export const statusLabel = (status: string) => ({ healthy: 'Healthy', failing: 'Needs attention', unknown: 'Unknown', open: 'Open', acknowledged: 'Investigating', resolved: 'Recovered', superseded: 'Target superseded', removed: 'Monitor removed', invalidated: 'Invalidated', pending: 'Awaiting approval', approved: 'Approved', executed: 'Executed', rejected: 'Rejected' })[status] ?? status;
export const badge = (status: string) => `<span class="badge ${esc(status)}">
  <span class="status-dot">
  </span>${esc(statusLabel(status))}</span>`;
