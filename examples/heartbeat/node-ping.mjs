// Report a successful run to Sentinel. Node 18 or newer, no dependencies.
// Environment: SENTINEL_URL, SENTINEL_HB_ID, SENTINEL_HB_TOKEN_FILE (mode 0600). Optional: SENTINEL_RUN_ID.
import { readFileSync, statSync } from 'node:fs';

const { SENTINEL_URL: url, SENTINEL_HB_ID: id, SENTINEL_HB_TOKEN_FILE: tokenFile, SENTINEL_RUN_ID: runId } = process.env;
if (!url || !id || !tokenFile) { console.error('Set SENTINEL_URL, SENTINEL_HB_ID and SENTINEL_HB_TOKEN_FILE.'); process.exit(2); }
if (statSync(tokenFile).mode & 0o077) { console.error(`Refusing: ${tokenFile} is accessible to others.`); process.exit(2); }
try {
  const response = await fetch(`${url}/hb/${id}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${readFileSync(tokenFile, 'utf8').trim()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ runId: runId ?? new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z' }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) { console.error(`Sentinel answered HTTP ${response.status}.`); process.exit(1); }
  console.log(await response.text());
} catch (error) {
  console.error(`Could not reach Sentinel: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
}
