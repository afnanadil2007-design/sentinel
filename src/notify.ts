import { Store } from './store.js';
import { Fault, id, type Incident, type Monitor, type NotificationSummary, type Observation } from './types.js';

export type NotificationKind = 'incident.opened' | 'incident.resolved' | 'test';
export type SendResult =
    | { ok: true; providerMessageId: string | null }
    | { ok: false; retryable: boolean; retryAfterMs?: number; error: string };
/** A delivery channel. Implementations receive finished text only: no URLs, callbacks or commands. */
export interface Notifier {
    readonly channel: 'telegram';
    send(text: string, signal: AbortSignal): Promise<SendResult>;
}
export interface OutboxRow {
    id: string;
    eventKey: string;
    kind: NotificationKind;
    monitorId: string | null;
    incidentId: string | null;
    state: 'pending' | 'sending' | 'sent' | 'failed' | 'expired';
    attempts: number;
    nextAttemptAt: number;
    lastError: string | null;
    providerMessageId: string | null;
    createdAt: number;
    updatedAt: number;
    sentAt: number | null;
}
interface Payload {
    severity?: string;
    monitorName?: string;
    monitorKind?: string;
    symptom?: string;
    lastHealthyAt?: number | null;
    episode?: string;
    at?: number;
    text?: string;
}
export const MAX_ATTEMPTS = 8;
export const SEND_TIMEOUT_MS = 10_000;
const LEASE_MS = 30_000;
const EVENT_MAX_AGE_MS = 24 * 3600_000;
const TELEGRAM_HOST = 'https://api.telegram.org';
const TOKEN_PATTERN = /\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g;
/** Remove control characters and anything shaped like a bot token, then bound the length. */
export function clean(text: unknown, max = 200): string {
    return String(text ?? '').replace(TOKEN_PATTERN, '[redacted]').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}
const utc = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
export function buildText(kind: NotificationKind, payload: Payload): string {
    if (kind === 'test')
        return clean(payload.text ?? 'Sentinel test message. Delivery path works.', 300);
    const head = `Sentinel ${kind === 'incident.opened' ? 'ALERT' : 'RECOVERED'} [${clean(payload.severity, 4)}] ${clean(payload.monitorName, 100)}`;
    const lines = [head, clean(payload.symptom, 240)];
    if (kind === 'incident.opened') {
        lines.push(payload.lastHealthyAt ? `Last healthy observation: ${utc(payload.lastHealthyAt)}` : 'No healthy observation has been recorded for this target revision.');
        lines.push('A symptom was observed. The cause has not been diagnosed.');
    }
    else {
        lines.push(`Recovery observed ${utc(payload.at ?? Date.now())}. Check the incident history before closing work.`);
    }
    lines.push(`Episode ${clean(payload.episode, 40)}`);
    return lines.join('\n');
}
function mapRow(row: Record<string, unknown>): OutboxRow {
    return {
        id: row.id as string, eventKey: row.event_key as string, kind: row.kind as NotificationKind,
        monitorId: row.monitor_id as string | null, incidentId: row.incident_id as string | null,
        state: row.state as OutboxRow['state'], attempts: Number(row.attempts), nextAttemptAt: Number(row.next_attempt_at),
        lastError: row.last_error as string | null, providerMessageId: row.provider_message_id as string | null,
        createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), sentAt: row.sent_at === null ? null : Number(row.sent_at),
    };
}
/**
 * Record a notification inside the caller's transaction. The unique event key makes a repeated transition a
 * no-op. Sample monitors never enqueue: they stay offline.
 */
export function enqueueIncidentEvent(store: Store, kind: 'incident.opened' | 'incident.resolved', incident: Incident, monitor: Monitor, observation: Observation): boolean {
    if (monitor.mode !== 'configured')
        return false;
    const last = store.lastHealthy(monitor.id, monitor.revision);
    const payload: Payload = {
        severity: incident.severity, monitorName: monitor.name, monitorKind: monitor.kind,
        symptom: observation.message, lastHealthyAt: last?.at ?? null, episode: incident.id, at: observation.at,
    };
    const result = store.db.prepare(`INSERT OR IGNORE INTO outbox(id,event_key,channel,kind,monitor_id,incident_id,payload,state,attempts,next_attempt_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'pending',0,?,?,?)`).run(id('ntf'), `telegram:${incident.id}:${kind}`, 'telegram', kind, monitor.id, incident.id, JSON.stringify(payload), observation.at, observation.at, observation.at);
    return Number(result.changes) === 1;
}
export function queueTest(store: Store, now: number): OutboxRow {
    return store.transaction(() => {
        const recent = store.db.prepare("SELECT MAX(created_at) AS at FROM outbox WHERE kind='test'").get() as { at: number | null };
        if (recent.at !== null && now - recent.at < 60_000)
            throw new Fault(429, 'A test message was queued less than a minute ago. Wait before sending another.');
        const key = id('ntf');
        store.db.prepare(`INSERT INTO outbox(id,event_key,channel,kind,payload,state,attempts,next_attempt_at,created_at,updated_at)
            VALUES(?,?,'telegram','test',?,'pending',0,?,?,?)`).run(key, `telegram:test:${key}`, JSON.stringify({ text: 'Sentinel test message. If you can read this, the Telegram path works. No incident is open.' }), now, now, now);
        store.audit('notifications', 'notification.test.queued', 'system', 'Operator requested a test delivery.', now);
        return mapRow(store.db.prepare('SELECT * FROM outbox WHERE id=?').get(key) as Record<string, unknown>);
    });
}
export function recentDeliveries(store: Store, limit = 20): OutboxRow[] {
    return (store.db.prepare('SELECT * FROM outbox ORDER BY rowid DESC LIMIT ?').all(Math.min(limit, 50)) as Record<string, unknown>[]).map(mapRow);
}
export function notificationSummary(store: Store, configured: boolean): NotificationSummary {
    const counts = store.db.prepare(`SELECT
        SUM(CASE WHEN state IN ('pending','sending') THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN state IN ('failed','expired') THEN 1 ELSE 0 END) AS failed,
        MAX(sent_at) AS sent FROM outbox`).get() as { pending: number | null; failed: number | null; sent: number | null };
    return {
        channel: 'telegram',
        state: !configured ? 'not-configured' : store.control('notify-telegram') === 'disabled' ? 'disabled' : 'enabled',
        pending: Number(counts.pending ?? 0), failed: Number(counts.failed ?? 0), lastSentAt: counts.sent === null ? null : Number(counts.sent),
    };
}
export function setNotificationsEnabled(store: Store, enabled: boolean, actor: string, now: number): void {
    store.transaction(() => {
        store.setControl('notify-telegram', enabled ? 'enabled' : 'disabled');
        store.audit(actor, 'notification.channel.changed', 'system', enabled ? 'Telegram delivery enabled.' : 'Telegram delivery paused. Queued events wait.', now);
    });
}
/** Exponential backoff from 30 s to 1 h with +/-20% jitter. `random` is injectable for deterministic tests. */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
    const base = Math.min(3600_000, 30_000 * 2 ** Math.max(0, attempts - 1));
    return Math.round(base * (0.8 + 0.4 * random()));
}
export class Dispatcher {
    private busy = false;
    constructor(private store: Store, private notifier: Notifier | null, private clock: () => number = Date.now, private random: () => number = Math.random) { }
    get configured(): boolean { return this.notifier !== null; }
    private claim(now: number, limit: number): OutboxRow[] {
        return this.store.transaction(() => {
            this.store.db.prepare("UPDATE outbox SET state='expired',last_error='Event expired before it could be delivered.',updated_at=? WHERE state IN ('pending','sending') AND created_at<? AND lease_until<=?").run(now, now - EVENT_MAX_AGE_MS, now);
            // An earlier event of the same incident must reach a terminal state first, so a recovery never overtakes its alert.
            const rows = this.store.db.prepare(`SELECT * FROM outbox WHERE ((state='pending' AND next_attempt_at<=?) OR (state='sending' AND lease_until<=?))
                AND NOT EXISTS (SELECT 1 FROM outbox p WHERE p.incident_id=outbox.incident_id AND p.rowid<outbox.rowid AND p.state IN ('pending','sending'))
                ORDER BY rowid LIMIT ?`).all(now, now, limit) as Record<string, unknown>[];
            return rows.map(row => {
                this.store.db.prepare("UPDATE outbox SET state='sending',lease_until=?,attempts=attempts+1,updated_at=? WHERE id=?").run(now + LEASE_MS, now, row.id as string);
                return mapRow({ ...row, attempts: Number(row.attempts) + 1, state: 'sending' });
            });
        });
    }
    private finish(row: OutboxRow, result: SendResult, now: number): void {
        this.store.transaction(() => {
            if (result.ok) {
                this.store.db.prepare("UPDATE outbox SET state='sent',sent_at=?,updated_at=?,lease_until=0,last_error=NULL,provider_message_id=? WHERE id=?").run(now, now, result.providerMessageId, row.id);
                this.store.audit('notifications', 'notification.sent', row.incidentId ?? 'system', `${row.kind} accepted by Telegram after ${row.attempts} attempt(s).`, now);
                return;
            }
            const error = clean(result.error);
            if (result.retryable && row.attempts < MAX_ATTEMPTS) {
                const wait = result.retryAfterMs !== undefined ? Math.min(3600_000, Math.max(1000, result.retryAfterMs)) : backoffMs(row.attempts, this.random);
                this.store.db.prepare("UPDATE outbox SET state='pending',next_attempt_at=?,updated_at=?,lease_until=0,last_error=? WHERE id=?").run(now + wait, now, error, row.id);
                return;
            }
            this.store.db.prepare("UPDATE outbox SET state='failed',updated_at=?,lease_until=0,last_error=? WHERE id=?").run(now, error, row.id);
            this.store.audit('notifications', 'notification.failed', row.incidentId ?? 'system', `${row.kind} failed permanently: ${error}`, now);
        });
    }
    /** Deliver due events. Never throws into the scheduler loop: failures are recorded on the event itself. */
    async tick(): Promise<number> {
        if (this.busy || !this.notifier || this.store.control('notify-telegram') === 'disabled')
            return 0;
        const probe = this.clock();
        if (!this.store.db.prepare("SELECT 1 FROM outbox WHERE (state='pending' AND next_attempt_at<=?) OR (state='sending' AND lease_until<=?) LIMIT 1").get(probe, probe))
            return 0;
        this.busy = true;
        let delivered = 0;
        try {
            for (const row of this.claim(this.clock(), 2)) {
                let result: SendResult;
                try {
                    const payload = JSON.parse((this.store.db.prepare('SELECT payload FROM outbox WHERE id=?').get(row.id) as { payload: string }).payload) as Payload;
                    result = await this.notifier.send(buildText(row.kind, payload), AbortSignal.timeout(SEND_TIMEOUT_MS));
                }
                catch (error) {
                    result = { ok: false, retryable: true, error: error instanceof Error && error.name === 'TimeoutError' ? 'Send timed out; delivery is unconfirmed.' : 'Send failed before a provider response.' };
                }
                this.finish(row, result, this.clock());
                if (result.ok)
                    delivered++;
            }
        }
        finally {
            this.busy = false;
        }
        return delivered;
    }
}
const TOKEN_SHAPE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const CHAT_SHAPE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;
/**
 * Real transport. The destination is a constant: no user-controlled URL, header or redirect can change where the
 * bot token is sent. `fetchImpl` exists so tests can exercise response mapping without a network.
 */
export class TelegramNotifier implements Notifier {
    readonly channel = 'telegram' as const;
    private readonly url: string;
    constructor(token: string, private chatId: string, private fetchImpl: typeof fetch = fetch) {
        if (!TOKEN_SHAPE.test(token))
            throw new Error('Telegram bot token has an unexpected shape.');
        if (!CHAT_SHAPE.test(chatId))
            throw new Error('Telegram chat id has an unexpected shape.');
        this.url = `${TELEGRAM_HOST}/bot${token}/sendMessage`;
    }
    async send(text: string, signal: AbortSignal): Promise<SendResult> {
        let response: Response;
        try {
            response = await this.fetchImpl(this.url, {
                method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error', signal,
                body: JSON.stringify({ chat_id: this.chatId, text: text.slice(0, 3500), disable_web_page_preview: true }),
            });
        }
        catch (error) {
            const name = error instanceof Error ? error.name : '';
            return { ok: false, retryable: true, error: name === 'TimeoutError' || name === 'AbortError' ? 'Request timed out; delivery is unconfirmed.' : 'Network error before a provider response.' };
        }
        let body: { ok?: boolean; description?: string; result?: { message_id?: number }; parameters?: { retry_after?: number } } = {};
        try {
            body = await response.json() as typeof body;
        }
        catch { /* A non-JSON body is handled by status below. */ }
        if (response.status === 200 && body.ok === true)
            return { ok: true, providerMessageId: body.result?.message_id === undefined ? null : String(body.result.message_id) };
        const detail = clean(body.description ?? '', 120);
        if (response.status === 429) {
            const seconds = body.parameters?.retry_after ?? Number(response.headers.get('retry-after'));
            const error = `Telegram rate limit (HTTP 429). ${detail}`;
            return Number.isFinite(seconds) && seconds > 0 ? { ok: false, retryable: true, retryAfterMs: seconds * 1000, error } : { ok: false, retryable: true, error };
        }
        if (response.status >= 500)
            return { ok: false, retryable: true, error: `Telegram service error (HTTP ${response.status}).` };
        return { ok: false, retryable: false, error: `Telegram rejected the request (HTTP ${response.status}). ${detail}` };
    }
}
