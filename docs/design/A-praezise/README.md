# Direction A „Präzise“

**Idea.** SpecHub as a document of record. A spec is read like well-made technical
documentation: white paper, ink-coloured neutrals, one strong cobalt accent for everything
interactive, serif headings (Source Serif 4) for document titles and sections, a clean sans
(Inter) for the UI and a code face (Source Code Pro) for every key. Requirements are
separated by hairlines and a thin left rule rather than boxed; the selected requirement gets
a cobalt rule and a faint tint. Structure comes from typography and alignment, not from
borders and colour fills, which keeps long specs calm, dense and easy to audit.

## Tokens

[`tokens.css`](tokens.css), generated from [`../tokens.py`](../tokens.py); contrast table:
[`contrast.md`](contrast.md) (all pairs pass AA, ratios also noted inline in the CSS).

| Group      | Values                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------- |
| Fonts      | sans Inter, headings Source Serif 4, mono Source Code Pro (OFL, `../fonts/`, no CDN)         |
| Type       | xs 11/16, sm 12.5/18, base 14/22, prose 15/24, md 16/24, lg 19/26, xl 24/30, 2xl 30/36 px    |
| Spacing    | 4 px grid: 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48                                            |
| Radii      | 3 / 6 / 8 px, pill                                                                           |
| Shadows    | three levels, used only for the floating panel and cards on the board                        |
| Accent     | light `#2443c4` (7.9:1 on white), dark `#8fa7ff` (7.7:1 on `#141820`)                        |
| Focus ring | 2 px gap in page colour + 2 px accent ring (`--focus-ring`), never removed                   |
| Status     | 12 sets (approved … blocked), each `-fg` / `-bg` / `-solid`; glyph + text, never colour only |

## Layout concept

- **App shell:** sticky top bar (52 px): logo, project switcher, primary navigation
  (Übersicht, Specs, Entscheidungen, Pläne, Audit) with an underline for the active area,
  search with `/`, Reviews count, theme, help (`?`), user.
- **Page header:** breadcrumb, key in a mono outline box plus serif title, one meta line
  (status badge, revision, approver, draft in progress), primary and secondary actions with
  their shortcut, underline tabs with counts.
- **Content:** three columns on documents: left outline (232 px, sticky; sections and
  requirements with coverage marks), reading column (max 780 px), right Verknüpfungen panel
  (384 px, sticky sheet with shadow, follows the selected requirement). Plan board uses the
  full width (max 1360 px).
- **Spec specifics:** coverage minimap (one cell per requirement, shape + colour + number)
  above the content; per requirement a link strip (Entscheidungen, Aufgaben, Nachweise,
  „Verknüpfungen l ›“); acceptance criteria collapsed except for the selected requirement.

## Mockups

| Page         | HTML                             | Light                                                  | Dark                                                 |
| ------------ | -------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| Spec         | [`spec.html`](spec.html)         | [`shots/spec-light.png`](shots/spec-light.png)         | [`shots/spec-dark.png`](shots/spec-dark.png)         |
| Entscheidung | [`decision.html`](decision.html) | [`shots/decision-light.png`](shots/decision-light.png) | [`shots/decision-dark.png`](shots/decision-dark.png) |
| Plan         | [`plan.html`](plan.html)         | [`shots/plan-light.png`](shots/plan-light.png)         | [`shots/plan-dark.png`](shots/plan-dark.png)         |

Append `?theme=dark` or `?theme=light` to force a scheme in the browser.
