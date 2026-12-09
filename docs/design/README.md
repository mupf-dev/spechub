# SpecHub visual design directions

Status: proposal, 2026-12-09. Three directions to choose from; the chosen one is implemented
in a later slice. Nothing in `packages/web/src` changes yet.

Basis: brief („sachlich, dicht, tastaturbedienbar, heller und dunkler Modus“, audience teams
for regulated customers), REQ-1.26, ADR-5, and the traceability concept
[`../ux/traceability-ux.md`](../ux/traceability-ux.md) (RefChip, link strip per requirement,
Verknüpfungen panel, coverage). All mockups show the same realistic content: SPEC-1 r2
approved with draft r3, REQ-1.10 … REQ-1.13 with ADR chips and coverage, the Verknüpfungen
panel of REQ-1.11, ADR-15 and PLAN-1 (stale on r1, 8 tasks, one focused card).

| Direction                                 | One line                                                                                                                                        | Spec page (light)                     |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| [A „Präzise“](A-praezise/README.md)       | Documentation-tool calm: white paper, ink neutrals, one cobalt accent, serif document headings, top bar + outline + sticky panel                | ![A](A-praezise/shots/spec-light.png) |
| [B „Struktur“](B-struktur/README.md)      | Workbench: activity rail, explorer tree project → spec → requirement, open-object tabs, inspector, status bar with live shortcuts, orange focus | ![B](B-struktur/shots/spec-light.png) |
| [C „Klar & freundlich“](C-klar/README.md) | Warm paper, soft cards, hyperlegible larger type, sidebar with labels, summary cards first, progressive disclosure                              | ![C](C-klar/shots/spec-light.png)     |

## Comparison

|                       | A „Präzise“                                                                                              | B „Struktur“                                                                                    | C „Klar & freundlich“                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Character             | calm, editorial, „document of record“; serif headings, hairlines, one accent                             | technical, IDE-like, everything visible at once; mono keys, borders, surface steps              | open, warm, approachable; cards, pills, shadows, big type                                |
| Density               | high (14 px UI, 15 px prose; ~3 requirements per screen with strip)                                      | highest (13.5 px; tree + content + inspector + status bar on one screen)                        | medium (15–16 px, more padding; ~2 requirements per screen, summary cards above)         |
| Keyboard              | shortcuts on buttons, `j`/`k`/`l`, focus ring in accent                                                  | strongest: tree navigation, tabs, status bar shows live keys, separate focus colour             | same shortcuts, larger focus targets, help in the sidebar                                |
| Best for              | mixed teams in regulated settings: maintainers, reviewers, auditors reading long specs                   | power users and maintainers who work in SpecHub all day, agent supervisors                      | occasional users: product owners, customer reviewers, management                         |
| Risk                  | can feel plain if the typography is not executed carefully                                               | intimidating for business reviewers; tree and tabs need new state and data loading              | fewer requirements per screen; long specs need more scrolling                            |
| Implementation effort | **low–medium**: replace tokens, restyle components, add outline column; shell stays a top bar like today | **high**: new full-height shell, lazy tree API, open-object tabs, inspector routing, status bar | **medium**: new sidebar shell, card styles, summary cards (coverage data already exists) |

All three share the same token names (`tokens.css`), status semantics (12 statuses, each
with text, tint and mark colour; shape/glyph + text, never colour only), the 4 px spacing
grid and the focus-ring contract, so the later implementation can swap directions without
touching component markup.

## Recommendation

**A „Präzise“**, with two borrowings from B:

1. It matches the brief best: factual and dense, and it reads like the controlled document
   that regulated customers expect, while staying friendly enough for occasional reviewers.
2. It is the cheapest to implement: today's structure (top bar, content, side panel from the
   traceability slice) stays; the work is tokens, typography, the outline column and the
   restyled chips/panel. Risk is low.
3. Borrow from B: the requirement **minimap** (already in A's mockup) and a **status-bar
   style shortcut hint** in the Verknüpfungen panel footer. Optionally later a collapsible
   tree in the outline column for maintainers.

C's summary cards are worth reusing on the project overview page, which is not part of this
round.

## Files

```
docs/design/
  README.md            this file
  tokens.py            palettes, type, radii, layout per direction (single source)
  build.py             writes <dir>/tokens.css, <dir>/contrast.md, <dir>/*.html; fails on AA misses
  content.py           sample content + shared component markup
  base.css             shared component layer (tokens only)
  render.mjs, render.sh  Playwright screenshots + pngquant
  fonts/               self-hosted OFL woff2 (latin subset) + licences
  A-praezise/ B-struktur/ C-klar/
    README.md          idea, tokens summary, layout concept
    tokens.css         design tokens (light + dark, ratios as comments)
    contrast.md        full WCAG table
    direction.css      shell and direction-specific styles
    spec.html decision.html plan.html   standalone mockups (CSS inlined, fonts from ../fonts)
    shots/<page>-<light|dark>.png       1440×900
```

## Rebuild

```sh
python3 docs/design/build.py
export BUILDBOX_OWNER=spechub-design
buildbox run --no-git --fetch docs/design <repo> \
  "set -e; docker run --rm -v \"\$PWD/docs/design\":/d mcr.microsoft.com/playwright:v1.65.2-noble sh /d/render.sh"
```

Mockups follow the system colour scheme; `?theme=dark` / `?theme=light` forces one.
