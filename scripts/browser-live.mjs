// Live-monitoring browser checks. The app runs in this process with an injected clock, a scripted probe and a recording
// notifier, so no external endpoint, bot or model is involved. It exercises the real UI against the real server.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { Store } from '../build/src/store.js';
import { Auth } from '../build/src/auth.js';
import { application } from '../build/src/server.js';
import { reconcileMonitors } from '../build/src/config.js';
import { newMonitor } from '../build/src/lifecycle.js';

const cache = join(homedir(), '.cache/ms-playwright');
const candidates = [
    process.env.SENTINEL_BROWSER, chromium.executablePath(),
    ...existsSync(cache) ? readdirSync(cache).filter(name => name.startsWith('chromium-')).map(name => join(cache, name, 'chrome-linux64/chrome')) : [],
    '/usr/bin/chromium',
];
const executablePath = candidates.find(path => path && existsSync(path));
if (!executablePath) throw new Error('No installed Chromium found. Set SENTINEL_BROWSER.');
mkdirSync('evidence', { recursive: true });
const temporary = mkdtempSync(join(tmpdir(), 'sentinel-live-'));
const store = new Store(join(temporary, 'live.db'));
const time = { now: Date.now() };
const sent = [];
const notifier = { channel: 'telegram', async send(text) { sent.push(text); return { ok: true, providerMessageId: String(sent.length) }; } };
// The probe returns whatever this table says for a target. Nothing here touches the network.
const script = new Map();
const probe = async (monitor, now) => ({
    id: `obs_${Math.random().toString(36).slice(2)}`, monitorId: monitor.id, revision: monitor.revision, target: monitor.target, at: now,
    outcome: script.get(monitor.target)?.outcome ?? 'healthy', message: script.get(monitor.target)?.message ?? 'HTTP 200 in 120 ms.',
    latencyMs: script.get(monitor.target)?.outcome === 'failing' ? null : 120, statusCode: script.get(monitor.target)?.outcome === 'failing' ? 503 : 200,
    daysRemaining: null, source: monitor.target, mode: monitor.mode,
});
const app = application(store, process.cwd(), { deployment: 'cloud', clock: () => time.now, notifier, probe });
const PASSWORD = 'correct horse battery staple';
const auth = new Auth(store, () => time.now);
await auth.createUser('alice', 'operator', PASSWORD);
await auth.createUser('victor', 'viewer', PASSWORD);
reconcileMonitors(store, [newMonitor({ id: 'configured-docs', name: 'Docs site (from file)', kind: 'http', target: 'https://docs.example.org', source: 'config' })], time.now);
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
const checks = [], issues = [];
const check = (name, condition) => { assert.ok(condition, name); checks.push(name); };
const tick = async (advanceMs = 0) => { time.now += advanceMs; await app.scheduler.tick(); await app.dispatcher.tick(); };
let browser;
try {
    browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
    page.on('console', message => { if (message.type() === 'error') issues.push(message.text()); });
    const button = (name, exact = true) => page.getByRole('button', { name, exact });
    const shot = (name, fullPage = true) => page.screenshot({ path: `evidence/${name}.png`, fullPage });
    const refresh = () => button('Refresh workspace').click();
    const live = () => page.locator('#live-region');

    // ---- Sign-in -------------------------------------------------------------------------------------------
    await page.goto(base);
    await page.getByRole('heading', { name: /Sign in to/ }).waitFor();
    check('Cloud deployment shows a real sign-in form and no demo role selector',
        await page.locator('#login-user').isVisible() && await button('Open operator workspace').count() === 0 && await button('Explore read-only').count() === 0);
    await shot('login-cloud', false);
    await page.locator('#login-user').fill('alice');
    await page.locator('#login-pass').fill('not the password');
    await button('Sign in').click();
    await page.locator('#login-error').filter({ hasText: 'Invalid username or password.' }).waitFor();
    check('Wrong password gives one generic error and clears the password field',
        (await page.locator('#login-pass').inputValue()) === '' && await page.locator('#login-pass').evaluate(element => element === document.activeElement));
    await page.locator('#login-pass').fill(PASSWORD);
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
    check('Signing in lands on the overview with the account named and no data-source switch',
        await button('Sign out alice').isVisible() && await page.locator('#mode').count() === 0 && (await page.locator('.provenance-tag').innerText()) === 'Cloud · live');
    check('A heading receives focus after navigation', await page.locator('#page-title').evaluate(element => element === document.activeElement));

    // ---- Overview with only a config-file monitor ----------------------------------------------------------
    await live().getByText('Docs site (from file)').waitFor();
    check('A monitor nobody has measured is Waiting, never Healthy',
        await page.locator('.ov-table tbody tr').first().innerText().then(text => /Waiting for first result/.test(text) && !/Healthy/.test(text)));
    check('Availability and latency are dashes until something is measured',
        await page.locator('.ov-table td.metric').allInnerTexts().then(cells => cells.every(cell => /—/.test(cell) && !/%| ms/.test(cell))));
    check('Notifications are shown as configured because a bot is present',
        await page.locator('.ov-chips').innerText().then(text => /Telegram alerts on/.test(text)));

    // ---- Add an HTTP monitor from the UI -------------------------------------------------------------------
    await button('Monitors').click();
    await page.getByRole('heading', { name: 'Monitors', level: 1 }).waitFor();
    await button('Add monitor').focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('#monitor-dialog');
    await dialog.waitFor();
    check('Add dialog is modal, named, and starts on the Name field',
        await dialog.getAttribute('aria-labelledby') === 'monitor-title' && await page.locator('#m-name').evaluate(element => element === document.activeElement));
    check('Only the fields for the chosen kind are submitted',
        await page.locator('#m-target-http').isEnabled() && await page.locator('#m-grace-hb').isDisabled() && await page.locator('#m-grace-hb').isHidden());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    check('Escape closes the dialog and returns focus to the Add button', await button('Add monitor').evaluate(element => element === document.activeElement));
    await button('Add monitor').click();
    await page.locator('#m-name').fill('Public API');
    await page.locator('#m-target-http').fill('http://127.0.0.1/admin');
    await button('Create monitor').click();
    await page.locator('#monitor-error').filter({ hasText: /Private, loopback/ }).waitFor();
    check('A private target is refused with a clear reason and the dialog stays open', await dialog.isVisible());
    await page.locator('#m-target-http').fill('https://api.example.org/health');
    await button('Create monitor').click();
    await page.getByRole('heading', { name: 'Public API', level: 2 }).waitFor();
    check('A new monitor opens its detail page in the Waiting state', await page.locator('.md-head').innerText().then(text => /Waiting for first result/.test(text)));
    check('The detail page names its owner', await page.locator('.md-facts').innerText().then(text => /Added in UI/.test(text)));

    // ---- Failure opens one incident; the edit needs confirmation -------------------------------------------
    script.set('https://api.example.org/health', { outcome: 'failing', message: 'HTTP 503 in 90 ms.' });
    await tick(); await tick(61_000);
    await refresh();
    await page.locator('.md-head').getByText('Failing').waitFor();
    check('Two failing checks show Failing and link to the incident', await button('Open the incident').isVisible());
    check('An alert for the opened incident reached the notifier exactly once',
        sent.filter(text => text.includes('ALERT') && text.includes('Public API')).length === 1 && !sent.some(text => text.includes('api.example.org')));
    await button('Edit').click();
    await page.locator('#m-target-http').fill('https://api.example.net/health');
    await button('Save changes').click();
    await page.locator('#monitor-warning').waitFor();
    check('Changing the target during an incident asks for confirmation instead of silently superseding',
        await page.locator('#monitor-warning').innerText().then(text => /supersed|new monitoring revision|start/i.test(text)) && await button('Confirm and save').isVisible());
    await button('Confirm and save').click();
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('.md-facts').getByText('https://api.example.net/health').waitFor();
    check('After confirming, the monitor shows its new target and starts again from Unknown',
        await page.locator('.md-head').innerText().then(text => /Waiting|Unknown/.test(text)));
    await button('Incidents').click();
    await button('All incidents').click();
    await page.getByText('Target superseded', { exact: true }).first().waitFor();
    check('The superseded incident is kept as history with a plain label', true);

    // ---- Heartbeat: one-time token, missed signal, recovery -----------------------------------------------
    await button('Monitors').click();
    await button('Add monitor').click();
    await page.getByLabel('Heartbeat', { exact: false }).first().check();
    await page.locator('#m-name').fill('Nightly backup');
    await page.locator('#m-interval-hb').fill('1');
    await page.locator('select[name="m-interval-hbUnit"]').selectOption({ label: 'minutes' });
    await page.locator('#m-grace-hb').fill('30');
    await page.locator('select[name="m-grace-hbUnit"]').selectOption({ label: 'seconds' });
    await page.locator('#m-desc').fill('Copies notes to the backup volume');
    await button('Create monitor').click();
    const secret = page.locator('#secret-value');
    await secret.waitFor();
    const token = (await secret.innerText()).trim();
    check('The token is shown once in a labelled dialog with a copy control', /^shb_[A-Za-z0-9_-]{43}$/.test(token) && await button('Copy').isVisible());
    await button('I have stored it').click();
    await secret.waitFor({ state: 'detached' });
    check('Closing the dialog removes the token from the page', !(await page.content()).includes(token));
    await page.getByRole('heading', { name: 'Nightly backup', level: 2 }).waitFor();
    check('Snippets use environment variables and never contain the token', await page.locator('.snippets').innerText().then(text => /SENTINEL_HB_TOKEN/.test(text) && !text.includes(token)));
    const monitorsApi = await (await fetch(`${base}/api/overview?mode=configured`, { headers: { cookie: (await context.cookies()).map(c => `${c.name}=${c.value}`).join('; ') } })).json();
    const hb = monitorsApi.monitors.find(m => m.name === 'Nightly backup');
    await shot('monitor-heartbeat-setup');
    const beat = (runId, bearer = token) => fetch(`${base}/hb/${hb.id}`, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(runId ? { runId } : {}) });
    check('A wrong token is refused', (await beat(undefined, 'shb_' + 'A'.repeat(43))).status === 401);
    time.now += 5_000;
    check('The real token is accepted', (await beat('run-1')).status === 200);
    await refresh();
    await page.locator('.md-head').getByText('Healthy').waitFor();
    check('A valid signal makes the monitor Healthy and records the signal', await page.locator('.md-facts').innerText().then(text => /Last signal/.test(text) && !/None yet/.test(text)));
    // Miss the window: interval 60 s + grace 30 s.
    await tick(91_000);
    await refresh();
    await page.locator('.md-head').getByText('Heartbeat overdue').waitFor();
    check('A missed heartbeat shows Overdue, opens an incident and sends one alert',
        sent.filter(text => text.includes('ALERT') && text.includes('Nightly backup')).length === 1 && await button('Open the incident').isVisible());
    await tick(60_000);
    check('Repeated overdue evaluations do not send more alerts', sent.filter(text => text.includes('Nightly backup')).length === 1);
    time.now += 1_000;
    await beat('run-2');
    await tick();
    await refresh();
    await page.locator('.md-head').getByText('Healthy').waitFor();
    check('One valid signal recovers it and a single recovery notice is sent',
        sent.filter(text => text.includes('RECOVERED') && text.includes('Nightly backup')).length === 1);
    await shot('monitor-detail-heartbeat');

    // ---- Overview with real states ------------------------------------------------------------------------
    await button('Overview').click();
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
    await tick();
    await refresh();
    await page.waitForTimeout(300);
    check('Overview counts match what the table shows',
        await page.evaluate(() => {
            const cards = Object.fromEntries([...document.querySelectorAll('.ov-card')].map(card => [card.querySelector('.ov-label').textContent, Number(card.querySelector('.ov-value').textContent)]));
            return cards.Monitors === document.querySelectorAll('.ov-table tbody tr').length;
        }));
    check('The strip of a measured monitor is described and uses more than colour',
        await page.locator('.ov-table .strip').first().getAttribute('role') === 'img' &&
        await page.evaluate(() => { const healthy = document.querySelector('.cell.healthy'), none = document.querySelector('.cell.none'); return !healthy || !none || getComputedStyle(healthy).height !== getComputedStyle(none).height; }));
    await shot('overview-live-1440');

    // ---- Pause, resume, archive, take-over ----------------------------------------------------------------
    await button('Nightly backup').click();
    await button('Pause').click();
    await page.locator('.md-head').getByText('Paused').waitFor();
    check('Pausing is immediate, labelled, and explains what resuming does', await page.locator('.ownership-note.warn').innerText().then(text => /Resuming starts from Unknown/.test(text)));
    check('A paused monitor refuses signals', (await beat('run-3')).status === 409);
    await button('Resume').click();
    await page.locator('.md-head').getByText(/Waiting|Healthy|Unknown/).first().waitFor();
    await button('Rotate token').click();
    await page.locator('#confirm-dialog').waitFor();
    check('Rotating asks first and says what breaks', await page.locator('#confirm-body').innerText().then(text => /stops working immediately/.test(text)));
    await button('Issue new token').click();
    const rotated = (await page.locator('#secret-value').innerText()).trim();
    check('A rotated token differs and the old one stops working at once', rotated !== token && (await beat('run-4')).status === 401);
    await button('I have stored it').click();
    await button('All monitors').click();
    await button('Docs site (from file)').click();
    await button('Take over in UI').waitFor();
    check('A config-owned monitor offers take-over and no edit or archive',
        await button('Take over in UI').isVisible() && await button('Edit').count() === 0 && await button('Archive').count() === 0 &&
        await page.locator('.ownership-note').innerText().then(text => /configuration file/.test(text)));
    await button('Take over in UI').click();
    await button('Take over').click();
    await button('Edit').waitFor();
    check('After take-over the monitor is editable in the UI', await page.locator('.md-facts').innerText().then(text => /Added in UI/.test(text)));
    await button('Archive').click();
    check('Archiving asks for confirmation and states that it cannot be undone', await page.locator('#confirm-body').innerText().then(text => /cannot be restored/.test(text)));
    await button('Cancel').click();
    check('Cancelling returns focus to the Archive button', await button('Archive').evaluate(element => element === document.activeElement));
    await button('Archive').click();
    await button('Archive monitor').click();
    await page.getByText('Archived monitors (1)').waitFor();
    check('An archived monitor leaves the list but stays readable', await page.locator('.archived-list').isVisible());
    await page.locator('.archived-list summary').click();
    await page.locator('.archived-list').getByRole('button', { name: 'Docs site (from file)' }).click();
    await page.locator('.historical-notice').waitFor();
    check('An archived monitor offers no actions', await page.locator('.md-actions').count() === 0);

    // ---- Notifications ------------------------------------------------------------------------------------
    await button('Notifications').click();
    await page.getByRole('heading', { name: 'Telegram alerts' }).waitFor();
    check('Delivery list shows delivered events and says that phone receipt is not claimed',
        await page.locator('.ov-table').innerText().then(text => /Delivered to Telegram/.test(text) && /Incident opened/.test(text) && /Incident recovered/.test(text)) &&
        await page.locator('.ntf-facts').innerText().then(text => /confirmed by the person who receives it/.test(text)));
    check('Alerts never expose the target URL or recipients', !(await page.locator('#live-region').innerText()).match(/api\.example|chat/i));
    await button('Send a test message').click();
    await tick();
    await refresh();
    await page.getByText('Test message', { exact: true }).first().waitFor();
    check('A test message is sent and listed', sent.some(text => /^Sentinel test message/.test(text)));
    await button('Pause alerts').click();
    await page.getByText('Paused', { exact: true }).first().waitFor();
    check('Pausing alerts disables the test button', await button('Send a test message').isDisabled());
    await button('Resume alerts').click();
    await shot('notifications');

    // ---- Audit paging -------------------------------------------------------------------------------------
    await button('Audit log').click();
    await page.getByText('Decision & execution history', { exact: true }).waitFor();
    check('The audit log lists the monitor lifecycle', await page.locator('#audit-entries').innerText().then(text => /monitor created/i.test(text)));

    // ---- Small screen -------------------------------------------------------------------------------------
    for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        for (const name of ['Overview', 'Monitors', 'Notifications']) {
            await button(name).click();
            await page.getByRole('heading', { name, level: 1 }).waitFor();
            const sizes = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
            check(`${name} has no document overflow at ${width}px`, sizes.document <= width);
        }
    }
    await page.setViewportSize({ width: 390, height: 900 });
    await button('Overview').click();
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
    check('Rows become labelled cards on a phone', await page.locator('.ov-table tbody tr').first().evaluate(row => getComputedStyle(row).display === 'block'));
    await shot('overview-live-390');
    await page.setViewportSize({ width: 1440, height: 1000 });

    // ---- Contrast on the new views ------------------------------------------------------------------------
    const contrastOf = () => page.evaluate(() => {
        const rgb = text => (text.match(/[\d.]+/g) || []).map(Number);
        const luminance = color => color.slice(0, 3).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
        const background = element => {
            const color = rgb(getComputedStyle(element).backgroundColor);
            if (color[3] === 1 || (color.length === 3)) return color;
            const parent = element.parentElement ? background(element.parentElement) : [255, 255, 255];
            const alpha = color[3] ?? 1;
            return color.slice(0, 3).map((value, index) => value * alpha + parent[index] * (1 - alpha));
        };
        return [...document.querySelectorAll('body *')]
            .filter(element => element.getClientRects().length && [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()) && !element.closest('[aria-hidden=true],button:disabled,.sr-only'))
            .map(element => {
                const style = getComputedStyle(element), foreground = luminance(rgb(style.color)), base = luminance(background(element));
                return { text: element.textContent.trim().slice(0, 45), where: `${element.tagName.toLowerCase()}.${element.className}`.slice(0, 50), size: parseFloat(style.fontSize), ratio: (Math.max(foreground, base) + .05) / (Math.min(foreground, base) + .05) };
            }).filter(result => result.ratio < (result.size >= 24 ? 3 : 4.5));
    });
    const contrast = [];
    for (const name of ['Overview', 'Monitors', 'Notifications']) { await button(name).click(); await page.getByRole('heading', { name, level: 1 }).waitFor(); contrast.push(...await contrastOf()); }
    if (contrast.length) console.error('Contrast failures:', JSON.stringify(contrast.slice(0, 12)));
    check('Overview, Monitors and Notifications meet computed contrast thresholds', contrast.length === 0);

    // ---- Viewer role --------------------------------------------------------------------------------------
    await button('Sign out alice').click();
    await page.locator('#login-user').waitFor();
    check('Signing out returns to the sign-in form', await page.locator('#login-pass').inputValue() === '');
    await page.locator('#login-user').fill('victor');
    await page.locator('#login-pass').fill(PASSWORD);
    await button('Sign in').click();
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
    await button('Monitors').click();
    await page.getByRole('heading', { name: 'Monitors', level: 1 }).waitFor();
    check('A viewer sees the monitors but no way to add, edit or archive', await button('Add monitor').count() === 0 && await page.getByText('Read-only session').isVisible());
    await page.locator('.link-button').first().click();
    check('A viewer sees no monitor actions', await page.locator('.md-actions').count() === 0);
    await button('Notifications').click();
    await page.getByRole('heading', { name: 'Telegram alerts' }).waitFor();
    check('A viewer cannot pause or test alerts', await button('Send a test message').count() === 0 && await page.getByText('Only operators can pause alerts or send a test.').isVisible());
    // The server refuses what the UI hides.
    const viewerCookie = (await context.cookies()).map(c => `${c.name}=${c.value}`).join('; ');
    const forbidden = await fetch(`${base}/api/monitors`, { method: 'POST', headers: { cookie: viewerCookie, origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', kind: 'heartbeat', intervalMs: 60000 }) });
    check('The API refuses a viewer even if the UI is bypassed', forbidden.status === 403);

    check('No token or password reached the page output', !(await page.content()).includes(rotated) && !(await page.content()).includes(PASSWORD));
    // Chrome logs every non-2xx response. The test provokes exactly three on purpose: a wrong password (401), a private
    // target (400) and the confirm-before-supersede step (409). Anything else, or any page exception, is a failure.
    const provoked = ['status of 401', 'status of 400', 'status of 409'];
    const unexpected = issues.filter(text => !(text.startsWith('Failed to load resource') && provoked.some(code => text.includes(code))));
    const matched = issues.length - unexpected.length;
    if (unexpected.length) console.error('Browser errors:', JSON.stringify(unexpected));
    check('No unexpected browser errors; only the three provoked responses were logged', unexpected.length === 0 && matched === 3);
    const report = { checks: checks.length, passed: checks.length, assertions: checks, contrastViolations: contrast, unexpectedErrors: unexpected, provokedResponses: matched, browser: await browser.version(),
        testData: 'In-process server, injected clock, scripted probe and a recording notifier. No network, bot token or model.' };
    writeFileSync('evidence/browser-live.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ passed: checks.length, unexpectedErrors: unexpected }));
} finally {
    await browser?.close();
    await new Promise(resolve => { app.server.close(() => resolve()); app.server.closeAllConnections(); });
    app.heartbeatServer?.close();
    store.close();
    rmSync(temporary, { recursive: true, force: true });
}
