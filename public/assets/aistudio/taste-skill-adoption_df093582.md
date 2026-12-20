# taste-skill adoption — Kingmaker landing-page standard

**Decision (2026-11-20):** Leonxlnx/taste-skill v2.5.1 (`design-taste-frontend`) adopted as the Gate 2→3 standard for Kingmaker landing pages. Validated on two real pages in one session:

- **DONUT** (K8s-native agentic VMS) — GATE: PASS. Triptych hero, graphite-safety-orange, Host Grotesk, pinned-chapters moment, grain-gradient effect. 7 sections.
- **Onvify** (ONVIF conformance readiness) — materially clean; formal gate OPEN 1 (rounds ran out one trim before the fix; standalone checker confirms it passes). Centred hero with the report window, soot-pale-lime, Epilogue, line-carries-colour moment, gradient-mesh effect. 5 sections.

The shared deal history forced full variety between the two pages — the anti-sameness machinery works.

## Operating notes for any agent running it

1. **Self-host fonts first.** Google Fonts and jsdelivr are blocked in the Claude workspace (ERR_BLOCKED_BY_ORB); fallback-font metrics caused ~60 of DONUT's first 91 failures. Use @fontsource woff2 via npm; copy diagram icons from the kit's `assets/icons/demo/`.
2. **Drop `bg-band` and `bg-dots` on dark pages.** Both dealt grounds break the checker (section inset/min-height; 1.5× padding vs uniform gaps). Report the drop.
3. **hero-lines stress extends your own h1's words.** Long words ("management", "Kubernetes") in narrow hero columns are fatal; reword before burning font re-deals.
4. **Statement moments (letters-assemble etc.) tend to fail the 55% phone fill bar** in their mandatory own-section; prefer re-dealing with `--fits section`.
5. **Use the kit's real fragment markup** (read `assets/ui/<id>/fragment.html`) — invented classes render unstyled and fail contrast.
6. **Waivers are legitimate** for kit-vs-checker conflicts (triptych's 64px hero button; diagram phone captions; the moment's inset stage). Max 5, documented.
7. **Budget:** one working session per page (run 1 ≈ 10 checker runs, run 2 ≈ 6). Only the gate applies waivers; standalone consistency runs don't.
8. Honesty constraints held throughout: no invented customers, prices, figures, or ONVIF test IDs/assertions; main action = mailto on `.example` until V supplies real domains/endpoints.

## Open items

- V to supply real domains/emails for donut.example / onvify.example before any public use.
- Upstream bug worth filing: brand term ("DONUT") not matching the checker's heading-noun glossary at gate time despite `holds()` passing in isolation.
- Next candidates: GoonerGraphics, Beuk launch page.
