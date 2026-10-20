# Design review and correction evidence

The supplied brief explicitly delegated routine design choices. The implementation used frontend-design and Impeccable's Operate guidance. Three compact visual studies were produced in `docs/design/directions.html` and an editable Figma board. Review folio was selected for evidence/decision adjacency; no interactive user selection was claimed.

Impeccable context and concept-seed were invoked; hook status reported enabled with default configuration. No claim is made that the hook intercepted every Codex edit. Two isolated critique assessments were delegated because the selected critique skill requires them. Assessment A inspected product/design/source and its own browser context. Assessment B ran the CLI detector and separate browser/DOM checks. They did not see each other's findings before returning.

Initial Assessment A scored 27/40 across ten usability heuristics. This was an initial diagnostic, not a score for the corrected build. It praised clear sample provenance, admitted uncertainty and bounded response scope. It found unnamed compact navigation, tiny operational text, missing mobile sign-out, undersized touch controls and excessive travel between evidence and response.

Assessment B's initial CLI scan returned one `dark-glow` warning at `web/index.html:0`. It was reviewed as a false positive: the main surface is light and the low-opacity navy shadow acts as neutral elevation, not a colored glow. The browser overlay was not injected because product CSP blocks inline/other-origin scripts; no security policy was weakened to run a design detector. Native browser MCP fresh-tab attempts encountered profile contention, so isolated installed Playwright Core contexts were used.

## Focused correction phase

- Explicit accessible names/titles on compact navigation; session ending remains available at every width.
- Operational text scale raised, evidence-index contrast darkened, controls/disclosures enlarged; 320px topbar overflow corrected.
- Evidence/response jump links and a compact queue at tablet/mobile widths. Primary response review moved earlier in its panel.
- Native review dialog kept, with explicit keyboard wrap after browser evidence exposed a reverse-tab escape. Cancel receives initial focus; Escape restores focus.
- Expected first-session handling uses a public session-status endpoint instead of generating a visible initial 401 browser error.
- Component CSS split into readable, ordered files under `web/styles/`, each under 400 lines. The cascade is explicit in `web/styles.css`.

Backend evidence in the same phase fixed configured-check starvation by filtering sample/disabled monitors before LIMIT, verified Host checks using a raw HTTP client, bounded DNS wait, and disabled removed configuration targets. Final boundary regression assertions cover public 192.0.66.x addresses and non-ASCII invalid signatures. Failed-action rollback and synthetic TLS coverage were added before final verification.

## Final evidence

`scripts/browser.mjs` launches a fresh isolated app/database and Chromium context. Its final JSON reports 37 successful assertions and no unexpected browser errors. It checks 1440, 1024, 768, 390 and 320 CSS-pixel widths, semantic navigation, session control, dialog focus/cancellation, approval/denial/rejection/audit, degraded refresh, empty and stale states, computed contrast in the selected incident view and reduced-motion computed transitions. Screenshots are saved under `evidence/`.

200% verification uses CSS zoom plus equivalent responsive reflow. Physical devices, browser-chrome zoom, complete screen-reader testing and other browser engines are not claimed. The contrast computation is a bounded rendered-view check, not complete WCAG conformance. No post-correction heuristic score was invented.

Figma artifact: https://www.figma.com/design/2qIyGXNKFkgz113tqj55ZJ. Direction board node `2:2`; implementation capture node `3:2`. Capture used a separate static synthetic-only HTML snapshot, leaving the application CSP unchanged. This dated artifact is not a live synchronization guarantee.
