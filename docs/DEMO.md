# Five-minute local walkthrough

1. Run `npm run build && npm start` on Node 22.23.2. Open the printed loopback URL and choose **Open operator workspace**. Point out the synthetic provenance banner and deterministic label.
2. Select **Public API**. Inspect its HTTP result, recorded latency, source timestamp, unknown root cause and raw payload. Switch through Timeline and Audit history with the keyboard arrow keys.
3. Open **Review response**. Show the exact action/arguments, original target revision, frozen evidence, rationale, uncertainty and limited scope. Cancel with Escape; nothing executed. Reopen and approve. The incident becomes Investigating; Audit history records approval and exactly one execution.
4. Select **Edge certificate**. Inspect its six-day synthetic expiry, assemble a response and reject it. No service changes occur. Stop execution with the kill switch: observation remains available and consequential controls are blocked. Restore execution deliberately.
5. Switch to **Configured checks** and Monitors. A fresh installation has an honest empty state. Configured definitions are loaded from an explicit file, never from the adjacent source repositories.
6. End the local session and choose **Explore read-only**. Inspect evidence; execution controls are disabled. On a phone-width viewport, use the named navigation buttons and the evidence/response jump links.

Default samples never probe their example hosts. Sample observations are a seeded snapshot, not a fake live feed. After enough elapsed time they are labeled stale. Persistent data remains across restarts; to repeat on a fresh synthetic dataset, start with a NEW `SENTINEL_DB` path, rather than deleting an existing database.

Proof files: `evidence/workspace-1440.png`, `workspace-390.png`, `approval-review.png`, `approval-denied.png`, `executed-audit.png`; automated journey in `scripts/browser.mjs` regenerates them using its own temporary database.
