# Sentinel visual system

The brief delegates routine direction selection. Mode: Operate. The primary act is reviewing evidence before a consequential decision, not admiring dashboard totals.

Seven grounded starting points: transit wayfinding, library reference slips, weather bulletins, service timetables, technical review folios, laboratory notebooks, and dispatch tickets. Impeccable's direction seed selected the fifth (seed:6a4ae2c382237833). We chose a technical review folio: an incident queue beside an evidence sheet and a bounded response panel. The user delegated selection; no interactive direction approval was claimed.

Three compact studies are in docs/design/directions.html. Review folio wins task clarity and source/decision adjacency. Dispatch board makes triage strong but splits evidence from decisions. Signal map makes topology visible but implies dependency data we do not possess.

The dealt streaming-wall direction was declined because hidden metadata and horizontal tile navigation delay incident comparison. Its useful discipline is a clearly selected focal item; the folio keeps a quiet queue and an unambiguous selected incident. Bitmap specimen was declined for body-text legibility; its discipline of a consistent scale is retained without pixel fonts. Labanotation was competitive on temporal evidence but weak on familiar controls: ordered timeline spacing is retained, no notation costume. No generated imagery.

## Tokens
- Page #f1f3f7; paper #ffffff; ink #172337; secondary #536176.
- Navigation #18263c; interactive #4b47bd; soft selection #eeedfa.
- Borders #dce1ea; failure #b23b36; caution #855b10; healthy #22644c.
- IBM Plex Sans for controls/body, IBM Plex Serif for incident titles, IBM Plex Mono only for measured values, paths and payloads. Self-hosted original OFL assets, attribution in docs/ATTRIBUTION.md.
- 4/8/12/16/24/32/48 spacing. 6px controls, 10px sheets. No decorative gradients or metric cards.

## Composition
A narrow dark navigation rail, a persistent incident queue, and a white work sheet. Evidence and response share a baseline. At 1024 the response stacks below evidence; at 768 the queue becomes a compact scrollable band; at 390 the page is one readable column with minimum 44px controls. Status always includes words as well as color.

## Interaction
Native buttons, tabs and details. Native modal only for binding approval; cancel receives initial focus. Focus rings are visible. Dialog shows exact action arguments and frozen evidence context, with a stable header/footer and independently scrolling body. Decision prose is 14px; payloads/metadata are 13px. The mobile queue has explicit scroll instructions. Effective-width reflow is tested without CSS zoom. Reduced-motion removes transitions. All observations include sample/configured provenance and timestamps. Stale is explicit. No simulated streaming activity. Loading, empty, denied, unavailable and success states use actionable copy.
