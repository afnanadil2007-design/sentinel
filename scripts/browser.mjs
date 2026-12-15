import { chromium } from 'playwright-core';
import { existsSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';

const cache = join(homedir(), '.cache/ms-playwright');
const candidates = [
    process.env.SENTINEL_BROWSER,
    chromium.executablePath(),
    ...existsSync(cache) ? readdirSync(cache).filter(name => name.startsWith('chromium-'))
        .map(name => join(cache, name, 'chrome-linux64/chrome')) : [],
    '/usr/bin/chromium',
];
const executablePath = candidates.find(path => path && existsSync(path));
if (!executablePath) throw new Error('No installed Chromium found. Set SENTINEL_BROWSER.');
mkdirSync('evidence', { recursive: true });
const reserve = createServer();
await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const temporary = mkdtempSync(join(tmpdir(), 'sentinel-browser-'));
const server = spawn(process.execPath, ['build/src/main.js'], {
    cwd: process.cwd(),
    env: { ...process.env, SENTINEL_DB: join(temporary, 'browser.db'), SENTINEL_PORT: String(port), SENTINEL_CONFIG: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
});
const base = `http://127.0.0.1:${port}`;
let output = '';
server.stdout.on('data', chunk => output += chunk);
server.stderr.on('data', chunk => output += chunk);
const checks = [], sizes = [], issues = [];
let expectedFailure = false;
const check = (name, condition) => { assert.ok(condition, name); checks.push(name); };
let browser;
try {
    for (let i = 0; i < 100; i++) {
        try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* Startup retry only. */ }
        if (i === 99) throw new Error(output);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && !expectedFailure) issues.push(message.text()); });
    const button = name => page.getByRole('button', { name, exact: true });
    const refresh = async () => {
        const heading = page.locator('.incident-sheet h2');
        const previousHeading = await heading.elementHandle();
        await button('Refresh workspace').click();
        // An already-visible heading belongs to the old view, not the completed refresh.
        await page.waitForFunction(previous => !previous.isConnected, previousHeading);
        await heading.waitFor();
        await previousHeading.dispose();
    };
    const screenshot = (name, fullPage = true) => page.screenshot({ path: `evidence/${name}.png`, fullPage });
    await page.goto(base);
    await button('Open operator workspace').click();
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
    check('Overview is the landing view and labels sample data as fictional',
        await page.getByText('Fictional sample data.', { exact: false }).first().isVisible() &&
        await page.locator('.provenance-tag').innerText() === 'Offline · fictional');
    check('Sample overview shows every sample monitor and never invents an availability figure',
        await page.locator('.ov-table tbody tr').count() === 4 && (await page.locator('.ov-table td.metric').allInnerTexts()).every(text => !/%/.test(text)));
    check('Strip cells are described for assistive technology', await page.locator('.ov-table .strip').first().getAttribute('aria-label').then(label => /Last 24 hours/.test(label ?? '')));
    await screenshot('overview-sample');
    await button('Incidents').click();
    await button('Review response').waitFor();
    check('Synthetic provenance and deterministic engine are visible',
        await page.getByText('Synthetic sample.', { exact: true }).isVisible() &&
        await page.getByText('Deterministic', { exact: true }).isVisible());
    check('Decision prose is at least 14px on desktop',
        await page.locator('.response-rationale').evaluate(element => parseFloat(getComputedStyle(element).fontSize) >= 14));

    for (const width of [1440, 1024, 768, 720, 640, 390, 320]) {
        await page.setViewportSize({ width, height: 1000 });
        const dimensions = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
        check(`No document overflow at ${width}px`, dimensions.document <= width);
        check(`Named navigation at ${width}px`, await button('Audit log').isVisible());
        check(`Session ending available at ${width}px`, await button('End local session').isVisible());
        sizes.push({ width, ...dimensions });
        if ([1440, 390].includes(width)) await screenshot(`workspace-${width}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    check('Mobile queue explains sideways scrolling', await page.locator('.queue-scroll-hint').isVisible());
    await page.locator('.incident-item').first().focus();
    await page.keyboard.press('Tab');
    check('Keyboard reaches the next mobile card',
        await page.locator('.incident-item').nth(1).evaluate(element => element === document.activeElement));
    check('Decision prose is at least 14px on mobile',
        await page.locator('.response-rationale').evaluate(element => parseFloat(getComputedStyle(element).fontSize) >= 14));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('tab', { name: 'Source evidence' }).focus();
    await page.keyboard.press('ArrowRight');
    check('Arrow keys select Timeline', await page.getByRole('tab', { name: 'Timeline' }).getAttribute('aria-selected') === 'true');
    await page.keyboard.press('End');
    check('End selects Audit history', await page.getByRole('tab', { name: 'Audit history' }).getAttribute('aria-selected') === 'true');
    await page.keyboard.press('Home');
    check('Home returns to Source evidence', await page.getByRole('tab', { name: 'Source evidence' }).getAttribute('aria-selected') === 'true');

    expectedFailure = true;
    await page.route('**/api/workspace?mode=*', route => route.fulfill({
        status: 503, contentType: 'application/json',
        body: JSON.stringify({ error: 'Local API temporarily unavailable. Refresh to try again.' }),
    }));
    await button('Refresh workspace').click();
    await page.locator('#notice').filter({ hasText: 'temporarily unavailable' }).waitFor();
    check('Degraded refresh preserves evidence and explains recovery', await page.locator('.incident-sheet h2').isVisible());
    await screenshot('degraded-refresh', false);
    await page.unroute('**/api/workspace?mode=*');
    expectedFailure = false;

    async function detailFixture(name, change, verify) {
        await page.route('**/api/incidents/*', async route => {
            const response = await route.fetch();
            const data = await response.json();
            change(data);
            await route.fulfill({ response, json: data });
        });
        await refresh();
        await verify();
        await screenshot(name);
        await page.unroute('**/api/incidents/*');
        await refresh();
    }
    await detailFixture('unknown-evidence', data => {
        Object.assign(data.observations[0], { outcome: 'unknown', statusCode: null, message: 'Synthetic check unavailable' });
    }, async () => {
        await page.getByText('Synthetic check unavailable', { exact: true }).first().waitFor();
        check('Unknown evidence blocks review and displays unavailable result',
            await button('Review response').isDisabled() &&
            await page.locator('.freshness-warning').innerText().then(text => text.includes('unknown')) &&
            await page.locator('.fact-grid').innerText().then(text => text.includes('Unavailable')));
    });
    await detailFixture('historical-response', data => {
        data.incident.state = 'superseded';
        data.incident.note = 'Target changed; no recovery inferred.';
        data.proposals.forEach(proposal => { proposal.state = 'invalidated'; proposal.invalidationReason = 'Target revision superseded.'; });
    }, async () => {
        await page.getByRole('heading', { name: 'Historical response' }).waitFor();
        check('Historical supersession removes Review and live approval wording',
            await button('Review response').count() === 0 &&
            await page.locator('.approval-footnote').innerText() === 'Historical record · execution unavailable' &&
            await page.locator('.historical-notice').first().innerText().then(text => text.includes('Target superseded')));
    });
    // Keep refresh asynchronous before the age/focus assertion, even on fast machines.
    await page.route('**/api/workspace?mode=*', async route => {
        await new Promise(resolve => setTimeout(resolve, 250));
        await route.continue();
    });
    await detailFixture('legacy-provenance', data => {
        Object.assign(data.incident, { state: 'superseded', provenance: 'legacy-ambiguous', revision: null, monitorSnapshot: null });
        data.monitor = null; data.unassignedObservations = data.observations; data.observations = [];
        data.proposals.forEach(proposal => { proposal.state = 'invalidated'; proposal.snapshot = null; proposal.contextDigest = null; });
    }, async () => {
        await page.getByRole('heading', { name: 'No verified episode evidence' }).waitFor();
        check('Legacy ambiguity is explicit and unassigned records remain inspectable',
            await page.locator('.episode-provenance').innerText().then(text => text.includes('ambiguous')) &&
            await page.locator('.legacy-records').isVisible() && await button('Review response').count() === 0);
    });

    const realTime = Date.now();
    await page.getByRole('tab', { name: 'Source evidence' }).focus();
    await page.clock.setFixedTime(new Date(realTime + 11 * 60_000));
    await page.clock.fastForward(15_001);
    await page.getByText('Stale observation', { exact: true }).waitFor();
    check('Age-only update preserves keyboard focus',
        await page.getByRole('tab', { name: 'Source evidence' }).evaluate(element => element === document.activeElement));
    check('Stale evidence disables Review and offers direct recovery',
        await button('Review response').isDisabled() && await button('Refresh evidence').isVisible() &&
        await page.locator('.freshness-warning').innerText().then(text => text.includes('stale')));
    await page.unroute('**/api/workspace?mode=*');
    await screenshot('stale-review');
    await page.clock.setFixedTime(new Date(realTime));
    await refresh();
    await button('Review response').click();
    check('Review initially focuses Cancel', await page.locator('#cancel-approval').evaluate(element => element === document.activeElement));
    const reviewText = await page.locator('#approval-content').innerText();
    check('Review displays frozen observations, rationale and uncertainty',
        reviewText.includes('Evidence included in this approval') && reviewText.includes('not a root cause'));
    check('Review displays the exact action and arguments', reviewText.includes('incident.acknowledge') && reviewText.includes('incidentId'));
    await screenshot('approval-review', false);
    for (const [width, height] of [[720, 500], [390, 844], [320, 780]]) {
        await page.setViewportSize({ width, height });
        const geometry = await page.locator('#approval').evaluate(element => {
            const title = element.querySelector('#approval-title').getBoundingClientRect();
            const body = element.querySelector('.dialog-body');
            const cancel = element.querySelector('#cancel-approval').getBoundingClientRect();
            return { title: title.top >= 0 && title.bottom <= innerHeight,
                body: body.scrollTop === 0, footer: cancel.top >= 0 && cancel.bottom <= innerHeight,
                fits: element.getBoundingClientRect().width <= innerWidth };
        });
        check(`Review title, body beginning and footer fit ${width}x${height}`, Object.values(geometry).every(Boolean));
        if (width === 390) await screenshot('approval-review-390', false);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.keyboard.press('Shift+Tab');
    check('Reverse Tab stays in the review dialog', await page.locator('#approval').evaluate(element => element.contains(document.activeElement)));
    await page.keyboard.press('Escape');
    await page.locator('#approval').waitFor({ state: 'hidden' });
    check('Escape returns focus without execution', await button('Review response').evaluate(element => element === document.activeElement));
    await button('Review response').click();
    await page.evaluate(() => fetch('/api/controls', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) }));
    expectedFailure = true;
    await button('Approve and execute').click();
    await page.locator('#approval-error').filter({ hasText: 'Execution is stopped' }).waitFor();
    check('Kill switch rejects a response already being reviewed', await page.locator('#approval-error').innerText().then(text => text.includes('stopped')));
    await screenshot('approval-denied', false);
    await button('Cancel').click();
    expectedFailure = false;
    await button('Restore execution').click();
    await button('Review response').click();
    await button('Approve and execute').click();
    await page.getByText('Response executed once', { exact: true }).waitFor();
    check('Approval acknowledges exactly the selected incident', await page.locator('.incident-subline').innerText().then(text => text.includes('Investigating')));
    check('Executed response says its approval was consumed', await page.locator('.approval-footnote').innerText() === 'Execution recorded · approval consumed');
    await page.getByRole('tab', { name: 'Audit history' }).click();
    check('Execution appears in the durable audit', await page.locator('#detail-panel').innerText().then(text => /action executed/i.test(text)));
    await screenshot('executed-audit');
    await page.getByRole('searchbox', { name: 'Find an incident' }).fill('does-not-exist');
    check('Empty search explains recovery', await page.getByText('No matches', { exact: true }).isVisible());
    await page.getByRole('searchbox').fill('');
    await page.getByRole('button', { name: /Edge certificate: certificate needs attention/ }).click();
    await button('Assemble response').waitFor();
    check('TLS expiry is inspectable', await page.locator('.fact-grid').innerText().then(text => text.includes('6 days')));
    await button('Assemble response').click();
    await button('Reject suggestion').click();
    await page.getByText('Rejected', { exact: true }).waitFor();
    check('Rejected response remains visible without execution wording', await page.locator('.approval-footnote').innerText() === 'Rejected · no action executed');
    await page.getByRole('combobox', { name: 'Data source' }).selectOption('configured');
    await button('Monitors').click();
    await page.getByText('No monitors', { exact: true }).waitFor();
    check('Live monitor view has an honest empty state', true);
    await screenshot('configured-empty');
    await page.getByRole('combobox', { name: 'Data source' }).selectOption('sample');
    await button('Incidents').click();
    await page.getByRole('tab', { name: 'Source evidence' }).waitFor();
    await page.clock.setFixedTime(new Date(realTime + 11 * 60_000));
    await refresh();
    await page.getByText('Stale observation', { exact: true }).waitFor();

    // Media queries see these effective CSS widths; neither CSS nor browser-chrome zoom is applied.
    for (const width of [720, 640, 390, 320]) {
        await page.setViewportSize({ width, height: width >= 640 ? 500 : 1000 });
        const geometry = await page.locator('.work-columns').evaluate(element => {
            const evidence = element.querySelector('.evidence-column').getBoundingClientRect();
            const response = element.querySelector('.response-column').getBoundingClientRect();
            return { evidence: evidence.width, response: response.width, stacked: response.top >= evidence.bottom };
        });
        check(`Readable stacked evidence and response at effective ${width}px`,
            geometry.stacked && geometry.evidence >= width - 130 && geometry.response >= width - 130);
        await page.getByRole('combobox', { name: 'Data source' }).focus();
        await page.keyboard.press('Tab');
        check(`Keyboard focus ring is visible at effective ${width}px`,
            await button('Refresh workspace').evaluate(element => element === document.activeElement && getComputedStyle(element).outlineStyle !== 'none'));
        if (width === 720) { await page.clock.fastForward(7000); await screenshot('reflow-720'); }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    const contrast = await page.evaluate(() => {
        const rgb = text => (text.match(/[\d.]+/g) || []).map(Number);
        const luminance = color => color.slice(0, 3).map(n => n / 255)
            .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
            .reduce((total, value, index) => total + value * [.2126, .7152, .0722][index], 0);
        const background = element => {
            const color = rgb(getComputedStyle(element).backgroundColor);
            if (color[3] === 1) return color;
            const parent = element.parentElement ? background(element.parentElement) : [255, 255, 255];
            const alpha = color[3] ?? 1;
            return color.slice(0, 3).map((value, index) => value * alpha + parent[index] * (1 - alpha));
        };
        return [...document.querySelectorAll('body *')]
            .filter(element => element.getClientRects().length && [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()) && !element.closest('[aria-hidden=true],button:disabled'))
            .map(element => {
                const style = getComputedStyle(element), foreground = luminance(rgb(style.color)), base = luminance(background(element));
                return { text: element.textContent.trim().slice(0, 45), size: parseFloat(style.fontSize),
                    ratio: (Math.max(foreground, base) + .05) / (Math.min(foreground, base) + .05) };
            }).filter(result => result.ratio < (result.size >= 24 ? 3 : 4.5));
    });
    check('Selected visible text meets computed contrast thresholds', contrast.length === 0);
    await button('End local session').click();
    await button('Explore read-only').click();
    await button('Incidents').click();
    await page.locator('.incident-sheet h2').waitFor();
    check('Read-only session disables execution control', await button('Stop execution').isDisabled());
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Audit log').click();
    await page.getByText('Decision & execution history', { exact: true }).waitFor();
    check('Mobile audit navigation works', true);
    check('Reduced motion is honored', await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches && getComputedStyle(document.querySelector('button')).transitionDuration === '0s'));
    check('No unexpected browser errors', issues.length === 0);
    const report = {
        checks: checks.length, passed: checks.length, assertions: checks, viewportChecks: sizes,
        contrastViolations: contrast, unexpectedErrors: issues,
        zoomMethod: 'No CSS zoom. Effective CSS viewports 720x500 and 640x500 exercise layout widths corresponding to 1440 and 1280 windows at 200%; this is responsive reflow testing, not browser UI zoom or text-only enlargement.',
        browser: await browser.version(), engine: 'Chromium', touch: 'Emulated viewports, no physical-device claim',
        testData: 'Fresh synthetic SQLite database; intercepted browser-only copies for unknown, superseded and legacy rendering. Backend/API tests independently verify actual ownership/lifecycle. No external endpoints or models.',
    };
    writeFileSync('evidence/browser.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ passed: checks.length, sizes, unexpectedErrors: issues }));
} finally {
    await browser?.close();
    server.kill('SIGTERM');
    await new Promise(resolve => {
        if (server.exitCode !== null) return resolve();
        server.once('exit', resolve);
        setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 15000).unref();
    });
    // Only this invocation's fresh temporary directory; never an existing ignored database.
    rmSync(temporary, { recursive: true, force: true });
}
