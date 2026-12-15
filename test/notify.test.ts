import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Dispatcher, MAX_ATTEMPTS, TelegramNotifier, backoffMs, buildText, clean, notificationSummary, queueTest, recentDeliveries, setNotificationsEnabled, type Notifier, type SendResult } from '../src/notify.js';
import { newMonitor, recordObservation } from '../src/lifecycle.js';
import { Agent } from '../src/agent.js';
import { Policy } from '../src/policy.js';
import { seedSamples } from '../src/seed.js';
import { Fault, type Observation } from '../src/types.js';
import { operator } from './helpers.js';

const T0 = 2_000_000_000_000;
class Fake implements Notifier {
    readonly channel = 'telegram' as const;
    sent: string[] = [];
    script: SendResult[] = [];
    delay = 0;
    async send(text: string): Promise<SendResult> {
        if (this.delay) await new Promise(r => setTimeout(r, this.delay));
        this.sent.push(text);
        return this.script.shift() ?? { ok: true, providerMessageId: String(this.sent.length) };
    }
}
const obs = (monitorId: string, outcome: Observation['outcome'], at: number, message = `Synthetic ${outcome}`): Observation => ({ id: `${monitorId}-${at}-${outcome}`, monitorId, at, outcome, message, latencyMs: 12, statusCode: outcome === 'healthy' ? 200 : 503, daysRemaining: null, source: 'test fixture', mode: 'configured' });
function live(t: { after(fn: () => void): void }, store = new Store(':memory:')) {
    t.after(() => store.close());
    store.putMonitor(newMonitor({ id: 'configured-api', name: 'Public API', kind: 'http', target: 'https://example.org/health', source: 'config' }));
    return store;
}
function open(store: Store, at = T0) {
    recordObservation(store, obs('configured-api', 'failing', at));
    return recordObservation(store, obs('configured-api', 'failing', at + 1))!;
}
const states = (store: Store) => recentDeliveries(store).reverse().map(r => `${r.kind}:${r.state}`);

test('opening and resolving an incident each enqueue one event atomically with the transition; nothing else does', t => {
    const store = live(t);
    const incident = open(store);
    recordObservation(store, obs('configured-api', 'failing', T0 + 2));
    assert.deepEqual(states(store), ['incident.opened:pending'], 'a continuing failure is not a new event');
    const agent = new Agent(store, () => T0 + 3), policy = new Policy(store, () => T0 + 3);
    const proposal = agent.propose(incident.id, operator.id);
    const { token } = policy.approve(proposal.id, operator, 300000, proposal.contextDigest!);
    policy.execute(proposal.id, proposal.action, proposal.args, token, operator);
    assert.deepEqual(states(store), ['incident.opened:pending'], 'acknowledgement sends nothing');
    recordObservation(store, obs('configured-api', 'healthy', T0 + 4));
    assert.equal(states(store).length, 1, 'one healthy observation does not resolve an HTTP incident');
    recordObservation(store, obs('configured-api', 'healthy', T0 + 5));
    assert.deepEqual(states(store), ['incident.opened:pending', 'incident.resolved:pending']);
});
test('a rolled-back transition leaves no outbox row; the unique event key makes a replay a no-op', t => {
    const store = live(t);
    assert.throws(() => store.transaction(() => { open(store); throw new Error('force rollback'); }), /force rollback/);
    assert.equal(recentDeliveries(store).length, 0);
    assert.equal(store.list('incidents').length, 0);
    const incident = open(store, T0 + 100);
    const row = store.db.prepare('SELECT event_key FROM outbox').get() as { event_key: string };
    assert.equal(row.event_key, `telegram:${incident.id}:incident.opened`);
    assert.equal(store.db.prepare("INSERT OR IGNORE INTO outbox(id,event_key,channel,kind,payload,state,next_attempt_at,created_at,updated_at) VALUES('x',?,'telegram','incident.opened','{}','pending',0,0,0)").run(row.event_key).changes, 0);
});
test('sample monitors never enqueue, even when a notifier is configured', async t => {
    const store = new Store(':memory:');
    t.after(() => store.close());
    seedSamples(store, T0);
    const fake = new Fake();
    assert.equal(recentDeliveries(store).length, 0);
    assert.equal(await new Dispatcher(store, fake, () => T0).tick(), 0);
    assert.deepEqual(fake.sent, []);
});
test('delivery success records the provider message id and audit; the message is minimal', async t => {
    const store = live(t);
    open(store);
    const fake = new Fake();
    assert.equal(await new Dispatcher(store, fake, () => T0 + 10).tick(), 1);
    const [row] = recentDeliveries(store);
    assert.equal(row!.state, 'sent');
    assert.equal(row!.providerMessageId, '1');
    assert.equal(row!.attempts, 1);
    const text = fake.sent[0]!;
    assert.match(text, /^Sentinel ALERT \[P1\] Public API\n/);
    assert.match(text, /Episode inc_/);
    assert.ok(!text.includes('example.org'), 'the target URL is not sent');
    assert.match(text, /not been diagnosed/);
    assert.ok(store.audits().some(a => a.kind === 'notification.sent'));
});
test('429 honors Retry-After, 5xx and timeouts back off with jitter, permanent 4xx fails at once, attempts are bounded', async t => {
    const store = live(t);
    open(store);
    let now = T0 + 10;
    const fake = new Fake();
    const dispatcher = new Dispatcher(store, fake, () => now, () => 0.5);
    fake.script = [{ ok: false, retryable: true, retryAfterMs: 90_000, error: 'Telegram rate limit (HTTP 429).' }];
    await dispatcher.tick();
    let row = recentDeliveries(store)[0]!;
    assert.equal(row.state, 'pending');
    assert.equal(row.nextAttemptAt, now + 90_000);
    now += 89_999;
    assert.equal(await dispatcher.tick(), 0, 'not retried before Retry-After elapses');
    now += 1;
    fake.script = [{ ok: false, retryable: true, error: 'Telegram service error (HTTP 502).' }];
    await dispatcher.tick();
    row = recentDeliveries(store)[0]!;
    assert.equal(row.attempts, 2);
    assert.equal(row.nextAttemptAt, now + 60_000, '30 s base doubled for the second attempt, jitter fixed at 1.0');
    now = row.nextAttemptAt;
    fake.script = [{ ok: true, providerMessageId: '77' }];
    await dispatcher.tick();
    assert.equal(recentDeliveries(store)[0]!.state, 'sent');
    // A permanent failure is not retried.
    const store2 = live(t);
    open(store2);
    const fake2 = new Fake();
    fake2.script = [{ ok: false, retryable: false, error: 'Telegram rejected the request (HTTP 403). Forbidden: bot was blocked by the user' }];
    await new Dispatcher(store2, fake2, () => T0 + 10).tick();
    const dead = recentDeliveries(store2)[0]!;
    assert.equal(dead.state, 'failed');
    assert.match(dead.lastError!, /blocked/);
    assert.ok(store2.audits().some(a => a.kind === 'notification.failed'));
    assert.equal(await new Dispatcher(store2, fake2, () => T0 + 10 ** 7).tick(), 0, 'failed events are not retried');
    // Bounded attempts for a service that never recovers.
    const store3 = live(t);
    open(store3);
    const fake3 = new Fake();
    fake3.script = Array.from({ length: 20 }, () => ({ ok: false as const, retryable: true, error: 'Telegram service error (HTTP 503).' }));
    let clock = T0 + 10;
    const d3 = new Dispatcher(store3, fake3, () => clock, () => 0.5);
    for (let n = 0; n < 20; n++) { await d3.tick(); clock += 3_700_000; }
    assert.equal(recentDeliveries(store3)[0]!.attempts, MAX_ATTEMPTS);
    assert.equal(recentDeliveries(store3)[0]!.state, 'failed');
    assert.equal(fake3.sent.length, MAX_ATTEMPTS);
});
test('backoff is exponential, capped at one hour and jittered within 20 percent', () => {
    assert.deepEqual([1, 2, 3, 4].map(n => backoffMs(n, () => 0.5)), [30_000, 60_000, 120_000, 240_000]);
    assert.equal(backoffMs(30, () => 0.5), 3_600_000);
    assert.equal(backoffMs(1, () => 0), 24_000);
    assert.equal(backoffMs(1, () => 1), 36_000);
});
test('a worker that crashed mid-send is recovered after its lease; the event is retried, not lost', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-ntf-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'n.db');
    let store = new Store(path);
    store.putMonitor(newMonitor({ id: 'configured-api', name: 'Public API', kind: 'http', target: 'https://example.org', source: 'config' }));
    open(store);
    // Simulate a claim followed by a crash: the row is `sending` with a live lease and never completed.
    store.db.prepare("UPDATE outbox SET state='sending', attempts=1, lease_until=? ").run(T0 + 30_000);
    store.close();
    store = new Store(path);
    t.after(() => store.close());
    const fake = new Fake();
    const d = new Dispatcher(store, fake, () => T0 + 29_999);
    assert.equal(await d.tick(), 0, 'a live lease is respected');
    assert.equal(await new Dispatcher(store, fake, () => T0 + 30_000).tick(), 1);
    assert.equal(recentDeliveries(store)[0]!.attempts, 2);
    assert.equal(recentDeliveries(store)[0]!.state, 'sent');
});
test('two dispatchers on one database never send the same event twice', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'sentinel-ntf2-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'n.db');
    const a = new Store(path), b = new Store(path);
    t.after(() => { a.close(); b.close(); });
    a.putMonitor(newMonitor({ id: 'configured-api', name: 'Public API', kind: 'http', target: 'https://example.org', source: 'config' }));
    open(a);
    const f1 = new Fake(), f2 = new Fake();
    f1.delay = f2.delay = 20;
    const [x, y] = await Promise.all([new Dispatcher(a, f1, () => T0 + 10).tick(), new Dispatcher(b, f2, () => T0 + 10).tick()]);
    assert.equal(x + y, 1);
    assert.equal(f1.sent.length + f2.sent.length, 1);
});
test('a recovery never overtakes its alert; if the alert fails permanently the recovery is still sent', async t => {
    const store = live(t);
    open(store);
    recordObservation(store, obs('configured-api', 'healthy', T0 + 2));
    recordObservation(store, obs('configured-api', 'healthy', T0 + 3));
    assert.deepEqual(states(store), ['incident.opened:pending', 'incident.resolved:pending']);
    let now = T0 + 10;
    const fake = new Fake();
    fake.script = [{ ok: false, retryable: true, retryAfterMs: 120_000, error: 'Telegram rate limit (HTTP 429).' }];
    const d = new Dispatcher(store, fake, () => now, () => 0.5);
    await d.tick();
    assert.equal(fake.sent.length, 1);
    assert.match(fake.sent[0]!, /ALERT/);
    now += 1000;
    assert.equal(await d.tick(), 0, 'the recovery waits while the alert is still retrying');
    fake.script = [{ ok: false, retryable: false, error: 'Telegram rejected the request (HTTP 400).' }];
    now += 120_000;
    await d.tick();
    now += 1;
    await d.tick();
    assert.deepEqual(states(store), ['incident.opened:failed', 'incident.resolved:sent']);
    assert.match(fake.sent.at(-1)!, /RECOVERED/);
});
test('events that cannot be delivered for a day expire instead of arriving late and stale', async t => {
    const store = live(t);
    open(store);
    const fake = new Fake();
    assert.equal(await new Dispatcher(store, fake, () => T0 + 25 * 3600_000).tick(), 0);
    assert.equal(recentDeliveries(store)[0]!.state, 'expired');
    assert.equal(fake.sent.length, 0);
});
test('pausing the channel holds events without losing them; an unconfigured server queues but never sends', async t => {
    const store = live(t);
    open(store);
    const fake = new Fake();
    setNotificationsEnabled(store, false, 'test-operator', T0 + 5);
    assert.equal(await new Dispatcher(store, fake, () => T0 + 10).tick(), 0);
    assert.equal(notificationSummary(store, true).state, 'disabled');
    assert.equal(notificationSummary(store, true).pending, 1);
    setNotificationsEnabled(store, true, 'test-operator', T0 + 6);
    assert.equal(await new Dispatcher(store, null, () => T0 + 10).tick(), 0);
    assert.equal(notificationSummary(store, false).state, 'not-configured');
    assert.equal(await new Dispatcher(store, fake, () => T0 + 10).tick(), 1);
});
test('test deliveries are rate limited and labelled as tests; they never reference an incident', t => {
    const store = live(t);
    const row = queueTest(store, T0);
    assert.equal(row.kind, 'test');
    assert.equal(row.incidentId, null);
    assert.throws(() => queueTest(store, T0 + 59_999), (e: unknown) => e instanceof Fault && e.status === 429);
    assert.doesNotThrow(() => queueTest(store, T0 + 60_000));
    assert.match(buildText('test', { text: 'Sentinel test message. x' }), /^Sentinel test message/);
});
test('error text and message fields are stripped of control characters and token-shaped strings', () => {
    const secret = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK';
    assert.equal(clean(`oops ${secret}\nnext`), 'oops [redacted] next');
    const text = buildText('incident.opened', { severity: 'P1', monitorName: `Name ${secret}\u0007`, symptom: `HTTP 503 ${secret}`, episode: 'inc_1', lastHealthyAt: null });
    assert.ok(!text.includes(secret));
    assert.ok(!/[\u0000-\u0008]/.test(text));
});
test('TelegramNotifier: destination is fixed, redirects are refused, responses map to retry classes, errors never carry the token', async () => {
    const token = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK';
    const calls: { url: string; init: RequestInit }[] = [];
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init! });
        return new Response(JSON.stringify(body), { status, headers });
    }) as typeof fetch;
    const signal = new AbortController().signal;
    const ok = await new TelegramNotifier(token, '-1001234567890', reply(200, { ok: true, result: { message_id: 42 } })).send('hello', signal);
    assert.deepEqual(ok, { ok: true, providerMessageId: '42' });
    assert.equal(calls[0]!.url, `https://api.telegram.org/bot${token}/sendMessage`);
    assert.equal(calls[0]!.init.redirect, 'error');
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { chat_id: '-1001234567890', text: 'hello', disable_web_page_preview: true });
    const limited = await new TelegramNotifier(token, '1', reply(429, { ok: false, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } })).send('x', signal);
    assert.deepEqual(limited.ok === false && [limited.retryable, limited.retryAfterMs], [true, 7000]);
    const server = await new TelegramNotifier(token, '1', reply(502, {})).send('x', signal);
    assert.deepEqual(server.ok === false && server.retryable, true);
    const blocked = await new TelegramNotifier(token, '1', reply(403, { ok: false, description: `Forbidden: bot was blocked by the user ${token}` })).send('x', signal);
    assert.equal(blocked.ok === false && blocked.retryable, false);
    assert.ok(blocked.ok === false && !blocked.error.includes(token));
    const boom = new TelegramNotifier(token, '1', (async () => { throw Object.assign(new TypeError(`fetch failed for https://api.telegram.org/bot${token}/sendMessage`), { cause: { code: 'ECONNRESET' } }); }) as typeof fetch);
    const network = await boom.send('x', signal);
    assert.ok(network.ok === false && network.retryable && !network.error.includes(token) && !network.error.includes('api.telegram.org'));
    const timeout = await new TelegramNotifier(token, '1', (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as typeof fetch).send('x', signal);
    assert.ok(timeout.ok === false && timeout.retryable && /unconfirmed/.test(timeout.error));
    assert.throws(() => new TelegramNotifier('not-a-token', '1'), /unexpected shape/);
    assert.throws(() => new TelegramNotifier(token, 'chat; DROP'), /unexpected shape/);
    assert.throws(() => new TelegramNotifier(token + '/../x', '1'), /unexpected shape/);
});
test('a notifier that throws or hangs is recorded as a retryable failure and never reaches the scheduler', async t => {
    const store = live(t);
    open(store);
    const throwing: Notifier = { channel: 'telegram', send: async () => { throw new Error('socket exploded 123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKK'); } };
    await new Dispatcher(store, throwing, () => T0 + 10).tick();
    const row = recentDeliveries(store)[0]!;
    assert.equal(row.state, 'pending');
    assert.ok(!row.lastError!.includes('AAAbbb'));
    assert.equal(store.list('incidents').length, 1, 'incident detection is unaffected by delivery trouble');
});
