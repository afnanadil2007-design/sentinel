// Historical UI regression proof. Intentionally exits 1 when the old frontend fails current requirements.
import { chromium } from 'playwright-core';
import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const revision = '2763279';
const base = process.env.SENTINEL_BASELINE_URL ?? 'http://127.0.0.1:4321';
const original = path => execFileSync('git', ['show', `${revision}:${path}`], {encoding:'utf8'});
const scripts = Object.fromEntries(['app','views','dom'].map(name => [
  `/${name}.js`, ts.transpileModule(original(`web/${name}.ts`), {compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText,
]));
const browser = await chromium.launch({executablePath:'/home/afnan/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',headless:true,args:['--no-sandbox']});
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    if (scripts[path]) return route.fulfill({contentType:'text/javascript',body:scripts[path]});
    if (path === '/') return route.fulfill({contentType:'text/html',body:original('web/index.html')});
    if (path.endsWith('.css')) return route.fulfill({contentType:'text/css',body:original(`web${path}`)});
    return route.continue();
  });
  await page.goto(base);
  await page.getByRole('button',{name:'Open operator workspace'}).click();
  await page.getByRole('button',{name:'Review response'}).waitFor();
  const before = {
    revision, method:'Historical frontend files served from local Git objects; current synthetic local API, new isolated browser context; no stored incident mutations.',
    rationaleFontPx:await page.locator('.response-rationale').evaluate(element=>parseFloat(getComputedStyle(element).fontSize)),
    mobileQueueHint:await page.locator('.queue-scroll-hint').count(),
    staleReviewEnabled:await page.getByRole('button',{name:'Review response'}).isEnabled(),
  };
  await page.screenshot({path:'.release-work/frontend-baseline-390.png',fullPage:true});
  writeFileSync('evidence/frontend-before.json',JSON.stringify(before,null,2)+'\n');
  assert.ok(before.rationaleFontPx>=14 && before.mobileQueueHint===1 && !before.staleReviewEnabled,
    'Historical frontend fails readable prose, discoverable mobile queue, and stale-review requirements');
} finally { await browser.close(); }
