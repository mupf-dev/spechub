# Direction C „Klar & freundlich“

**Idea.** SpecHub for the whole team, including product owners, auditors and customer
reviewers who open it once a week. Warm paper background, white cards with soft shadows,
pill-shaped controls, a violet accent and Atkinson Hyperlegible Next, a typeface designed for
low-vision readers (distinct 0/O, I/l/1; its slashed zero is intended). Each page starts with
summary cards (coverage, decisions, plan state, open questions) that answer „wo stehen wir?“
before the details. Requirements are cards with the link strip in a tinted tray; detail is
disclosed progressively (acceptance criteria collapsed except for the selected requirement).
Still keyboard-first, but with more air and larger type.

## Tokens

[`tokens.css`](tokens.css), generated from [`../tokens.py`](../tokens.py); contrast table:
[`contrast.md`](contrast.md) (all pairs pass AA).

| Group      | Values                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------- |
| Fonts      | sans/headings Atkinson Hyperlegible Next, mono Atkinson Hyperlegible Mono (OFL, no CDN)   |
| Type       | xs 12/16, sm 13.5/20, base 15/23, prose 16/25, md 17/25, lg 20/28, xl 26/32, 2xl 32/40 px |
| Spacing    | 4 px grid: 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48 (mostly 12–32 used)                     |
| Radii      | 6 / 10 / 14 px, pill for buttons, chips, tabs                                             |
| Shadows    | three soft, warm-tinted levels; cards rest on level 2, the panel floats on level 3        |
| Accent     | light `#5636c9` (7.6:1 on white), dark `#b4a3ff` (7.6:1 on `#1f1d24`)                     |
| Focus ring | 2 px gap + 2 px violet ring, also around focused cards                                    |
| Status     | 12 sets, same semantics as A/B; neutral statuses warmed to match the paper background     |

## Layout concept

- **App shell:** left sidebar (248 px): logo, project card (switcher), labelled navigation
  with icons and counts, sub-list of specs under „Specs“, help (`?`) and the signed-in user
  at the bottom. Light top bar with a wide rounded search (`/`), notifications, theme and a
  „Neu“ button.
- **Page header:** breadcrumb, large title (32 px) with the key as a soft pill, meta line,
  rounded actions, segmented tabs.
- **Content:** summary cards (4 across) on the spec page; below, two columns: requirement
  cards (fluid) and a floating Verknüpfungen card (400 px, sticky). The decision page puts
  the facts in a card and the text in a reading card next to the panel. The plan board uses
  rounded columns with cards that carry a coloured top edge per status.

## Mockups

| Page         | HTML                             | Light                                                  | Dark                                                 |
| ------------ | -------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| Spec         | [`spec.html`](spec.html)         | [`shots/spec-light.png`](shots/spec-light.png)         | [`shots/spec-dark.png`](shots/spec-dark.png)         |
| Entscheidung | [`decision.html`](decision.html) | [`shots/decision-light.png`](shots/decision-light.png) | [`shots/decision-dark.png`](shots/decision-dark.png) |
| Plan         | [`plan.html`](plan.html)         | [`shots/plan-light.png`](shots/plan-light.png)         | [`shots/plan-dark.png`](shots/plan-dark.png)         |
