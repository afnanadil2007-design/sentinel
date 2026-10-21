# Correction-pass design review

Method: dual-agent (A: `/root/release_design_a`; B: `/root/release_design_b`).
Frontend-design supplied the art direction: preserve the evidence-first technical
folio, Plex typography, quiet status colors and evidence/decision adjacency.
Impeccable Operate guidance supplied critique and craft checks. No new visual
world, decorative animation or wholesale redesign was introduced.

A inspected product/design/source and rendered desktop 1440, effective 720 and
mobile 390 in isolated browser contexts. B independently ran the source detector
and inspected fresh native tabs. A completed before B's findings entered the
parent synthesis. The initial diagnostic was 29/40, **not** a score for final code.

| Nielsen heuristic | Initial A score / 4 | Initial finding |
| --- | ---: | --- |
| System status | 3 | Freshness was a render-time snapshot. |
| Real-world language | 3 | Full revision IDs added reading effort. |
| Control/freedom | 3 | Cancel, Escape and focus return worked. |
| Consistency | 4 | Cohesive typography and native controls. |
| Error prevention | 3 | Dialog entry scrolled past reviewed context. |
| Recognition | 3 | Evidence/response adjacency; jump links on mobile. |
| Efficiency | 2 | Ordinary Tab/search navigation, no triage accelerator. |
| Minimalist design | 3 | Clear hierarchy; small desktop decision prose. |
| Error recovery | 2 | Stale warning lacked its corresponding action. |
| Help/documentation | 3 | Useful scope and uncertainty at decision points. |

## Findings and corrections

- **Dialog entry:** Initial Cancel focus scrolled the outer dialog to its bottom,
  hiding the title and exact action. The final dialog has a stable heading/action
  row and an independently scrolling evidence body. Cancel uses preventScroll;
  the body opens at zero. A rechecked 1440×1000 and 390×844; B rechecked 390×844
  and 720×450. Title, context beginning and controls were visible in each.
- **Text:** Decision prose is 14px on desktop/mobile; supporting evidence and
  payloads are 13px. Hierarchy remains in headings, spacing and weight. Long
  targets/revisions wrap without compressing evidence into narrow columns.
- **Freshness recovery:** Stale/unknown Review is disabled with a reason, Refresh
  evidence and a replacement path. The UI updates displayed age every fifteen
  seconds without rerendering focused controls or implying new observations.
  Static sample behavior is explicitly explained.
- **Terminal state:** Invalidated historical responses retain provenance and exact
  arguments but expose no Review or live approval wording. Executed responses say
  the approval is consumed; rejected responses say no action executed.
- **Mobile queue:** A visible sideways-scroll/Tab instruction, next-card peek,
  native scrollbar and keyboard access communicate the intentional horizontal
  strip. Evidence/response jump links remain available.

A found moderate cognitive load from repeated full IDs, mitigated by readable
wrapping and native payload disclosure. Extra triage accelerators and less repeated
identifier presentation remain optional refinements. No post-correction heuristic
score was invented. The significant emotional failure—execution controls appearing
before the beginning of review—is corrected.

B ran the CLI detector once before the final dialog/text changes. It returned one
`flat-type-hierarchy` warning at `web/index.html:0`, a false positive from static
loader markup/external CSS: rendered headings measured 27px with distinct body
roles. Browser mutation preflight succeeded, but CSP blocked the other-origin
`detect.js` injection. No overlay was displayed; no CSP restriction was relaxed.
The detector live server and owned tabs were stopped. Later browser assertions
cover final geometry and type; the initial detector is not claimed to scan final
CSS. Context explicitly reported no automatic edit hook active.

## Final rendered checks and limits

The parent inspected actual 720px reflow and 390px review screenshots, including
the beginning of the dialog and persistent controls. `scripts/browser.mjs` checks
1440/1024/768/720/640/390/320 CSS widths, effective-width stacked evidence/response,
keyboard focus, tabs, mobile queue, review, stale/unknown/legacy/historical states,
denial, execution audit and reduced motion. Unknown/legacy/superseded rendering
uses intercepted copies of local synthetic detail JSON; backend/API tests
independently exercise actual lifecycle and ownership. Final counts are in the
verification ledger and `evidence/browser.json`.

**No CSS zoom is used in the final harness.** 720×500 and 640×500 CSS viewports
exercise effective layout widths corresponding to 1440/1280 windows at 200%.
This is responsive reflow testing, not browser-chrome zoom or text-only enlargement.
The previous 1440×8771 CSS-zoom image and scrollWidth assertion do not prove
readable 200% browser zoom. Screenshots, stacked-column geometry, body width,
keyboard access and dialog bounds are checked separately. Physical devices, other
engines, screen-reader operation and complete WCAG conformance remain unverified.

During verification a programmatic-focus check incorrectly expected a keyboard
focus ring; it was corrected to navigate with Tab. Another run under concurrent
browser/test load timed out; the local redirect fixture budget was increased from
500ms to 2000ms, below the unchanged runtime five-second transport bound. Failures
are retained/recorded and final commands run sequentially.

The existing Figma board remains a dated earlier artifact; it was not updated or
used as proof of this pass. Questions skipped: zero unresolved priority design issues after the scoped
corrections. The brief fixed the visual direction and authorized their completion.
