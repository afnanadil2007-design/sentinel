# Known limits

- Local demonstration sessions enforce issued roles but do not prove identity. Keep this build on loopback; no public production deployment or authentication claim.
- No real model, provider adapter, learned router or guardrails-off/on model benchmark. The engine is explicitly deterministic. No model quality or injection-resistance percentage is claimed.
- HTTP and TLS configured checks work. Heartbeat is represented by a labeled sample scenario; authenticated live heartbeat ingestion, public status pages and external alert delivery are not implemented in this slice.
- Actions acknowledge an incident or pause one monitor for 5/15 minutes. There are no restart, deployment, shell, payment, external-publishing or destructive actions. Acknowledgement is not a repair.
- SQL-backed scheduling is durable with expiring leases, but the larger JARVIS queue/DLQ/circuit breakers, resource governor, Azure cost safety, retention, Terraform and deployment automation were deliberately not imported.
- No historical-data retention or disk quota enforcement. Observations/audit accumulate. SQLite synchronous work may block under heavy load; no endurance, load or production memory claim exists.
- Numeric token checks cannot establish full semantic correctness, entity/measurement association or arbitrary prose truth. Contradiction detection is narrow. The pure module is reusable without Kosh; no Kosh code was built or required.
- Chromium automation verifies specified widths, reduced motion, focus and 200% CSS zoom/reflow. Physical devices, other browser engines, browser-chrome zoom, screen-reader operation and a complete WCAG audit remain unverified.
- Computed text contrast was checked for the rendered incident view, not every possible data/state combination. Emulated viewport testing is not a physical touch-device claim.
- Synthetic TLS fixtures are public test keys copied with attribution. No user credentials, customer records, existing databases or original logs were copied.
- The CI file is present, but GitHub Actions and clean production deployment were not run remotely.

Highest-value next hardening: replace demo role selection with identity-backed local operator authentication before any shared access, then independently review the boundary. Highest-value next evaluation: held-out SQL-grounded scenarios and real-model runs, with failures published separately from deterministic fixture results.
