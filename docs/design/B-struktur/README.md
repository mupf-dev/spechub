# Direction B „Struktur“

**Idea.** SpecHub as a workbench for people who live in it all day. The layout borrows the
proven structure of code editors without imitating any of them: an activity rail, an
explorer tree that mirrors the domain (project → specs → sections → requirements, decisions,
plans → tasks), open objects as tabs, an inspector on the right and a status bar that always
shows where you are and which keys work right now. Compact Source Sans 3 for text, JetBrains
Mono for every key, a teal accent and a deliberately different, orange focus colour so the
keyboard position is never ambiguous. Requirements render like code with a key gutter:
maximum information per screen, everything reachable without the mouse.

## Tokens

[`tokens.css`](tokens.css), generated from [`../tokens.py`](../tokens.py); contrast table:
[`contrast.md`](contrast.md) (all pairs pass AA).

| Group   | Values                                                                                    |
| ------- | ----------------------------------------------------------------------------------------- |
| Fonts   | sans/headings Source Sans 3, mono JetBrains Mono (OFL, `../fonts/`, no CDN)               |
| Type    | xs 11/15, sm 12/17, base 13.5/20, prose 14/21, md 15/22, lg 17/24, xl 20/26, 2xl 24/30 px |
| Spacing | 4 px grid: 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48 (mostly 4–12 used)                      |
| Radii   | 2 / 4 / 6 px                                                                              |
| Shadows | almost none; separation by 1 px borders and surface steps                                 |
| Accent  | light `#0a6b75` (6.2:1 on white), dark `#4cc3ca` (8.4:1 on `#15191e`)                     |
| Focus   | separate colour: light `#c2410c`, dark `#ff9a52`; outer ring and inset ring for rows      |
| Status  | 12 sets, same semantics as A; status bar repeats the current object's status as text      |

## Layout concept

- **App shell (full-height grid):** title bar (38 px: logo, project, command field `/` or
  `Strg K`, Reviews, theme, user) · activity rail (48 px: Specs, Entscheidungen, Pläne,
  Reviews, Agenten, Audit) · explorer (272 px, filterable tree, `t` focuses it, `b` toggles
  it) · editor area with open-object tabs · inspector (344 px) · status bar (26 px).
- **Page header:** compact: breadcrumb, mono key in accent + title, one meta line, small
  buttons, tabs. No hero spacing.
- **Content width:** fluid inside the editor area; prose capped at about 860 px.
- **Side panels:** the inspector shows Verknüpfungen for the selected requirement or decision
  and a task preview on the plan board (why stale, diff, decisions, evidence). On the plan
  the explorer is collapsed (`b`) to give the five columns room.
- **Keyboard:** tree with arrow keys, `j`/`k` between requirements, `l` opens Verknüpfungen,
  `Enter` opens, `?` lists all keys; current shortcuts are always visible in the status bar.

## Mockups

| Page         | HTML                             | Light                                                  | Dark                                                 |
| ------------ | -------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| Spec         | [`spec.html`](spec.html)         | [`shots/spec-light.png`](shots/spec-light.png)         | [`shots/spec-dark.png`](shots/spec-dark.png)         |
| Entscheidung | [`decision.html`](decision.html) | [`shots/decision-light.png`](shots/decision-light.png) | [`shots/decision-dark.png`](shots/decision-dark.png) |
| Plan         | [`plan.html`](plan.html)         | [`shots/plan-light.png`](shots/plan-light.png)         | [`shots/plan-dark.png`](shots/plan-dark.png)         |
