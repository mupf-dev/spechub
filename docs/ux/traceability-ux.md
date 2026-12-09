# Traceability UX: decisions, specs, requirements, criteria, tasks, evidence

Status: concept, ready to implement (one focused round = all P1 items; P2 if time allows).
Author: UX review, 2026-12-09. Basis: `main` at `9767500` (phase 4 done, phase 5 contract).

User feedback that triggered this review:

> "Die Verknüpfung zwischen ADR, Spec und REQ ist noch unübersichtlich."

Reference: brief principle 3 ("Alles ist rückverfolgbar … in beide Richtungen navigierbar"),
REQ-1.8 (AC-1.8.2 "all decisions linked to it are listed, and vice versa"), REQ-1.12
(coverage), REQ-1.21 (context bundle: linked decisions **plus project-wide decisions**),
REQ-1.26 (dense, keyboard-operable, light/dark), ADR-5 (UI stack, `t()` catalogue,
shortcuts with `?` overlay), ADR-15 (stale rules).

## 0. How the evidence was collected

The stack ran on the build box (`docker compose`, sample project SPECHUB). Seeded via REST
(script: [`capture-shots.mjs`](capture-shots.mjs), runs in `mcr.microsoft.com/playwright:v1.65.2-noble`
with `--network host`):

- SPEC-1 r1 and SPEC-2 r1 approved; PLAN-1 on SPEC-1 r1 with TASK-1 … TASK-5
  (TASK-1 done with PR + test-run evidence, TASK-2 in progress with a commit, TASK-4 in progress).
- SPEC-1 r2 by a second user: REQ-1.8 text changed, **REQ-1.26 removed**, approved →
  PLAN-1, TASK-2 (REQ-1.8) and TASK-5 (REQ-1.26) stale. ADR-5 still links REQ-1.26.
- SPEC-1 r3 opened as a draft.

Screenshots were taken in light (1600 px) and dark (1280 px) mode; the ten most telling ones
are in [`shots/`](shots/). File names below refer to them.

| Shot                                 | What it shows                                                          |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `01-spec-top-light-1600.png`         | spec page, sidebar with 18 decisions as one flat list                  |
| `02-spec-req-trace-light-1600.png`   | `?req=REQ-1.8` opened: the trace panel is not visible                  |
| `05-spec-draft-r3-dark-1280.png`     | draft r3 with trace open: same, heading hidden under the top bar       |
| `04-spec-coverage-dark-1280.png`     | coverage tab: no decisions, bare task keys, full texts repeated        |
| `06-decisions-tab-dark-1280.png`     | decisions tab, "Verknüpfungen" column with up to 7 bare chips          |
| `21-full-decision-light-1280.png`    | ADR-15 detail: links as 3 bare chips at the very bottom                |
| `22-full-task-light-1280.png`        | TASK-2: "Entscheidungen: Keine." although 14 project-wide ADRs apply   |
| `13-task-removed-req-light-1600.png` | TASK-5: REQ-1.26 removed, still rendered as a normal link              |
| `10-plan-light-1600.png`             | plan board: REQ references as plain text, stale banner chips not links |
| `15-search-req-light-1600.png`       | search "REQ-1.8": "Keine Treffer"                                      |

## 1. Findings

Ordered by impact on the user's complaint. "Where" names the component; "Evidence" the shot
and/or code.

### F1 – The requirement trace opens where the user is not looking (critical)

- Where: `SpecPage` → `aside.spec-side` → `TracePanel` (`pages/spec/TracePanel.tsx`);
  CSS `.spec-layout { grid-template-columns: minmax(0,1fr) 16rem }`.
- Clicking a REQ key (styled like plain `code`, affordance only via `title` tooltip) renders
  the panel at the **top** of a 16 rem (256 px) sidebar, under the review box. For any
  requirement below the first screen the panel is off-screen; the user sees nothing happen.
  Focus jumps to the panel heading, so the page scrolls away from the requirement and the
  user loses their place.
- Evidence: `02-spec-req-trace-light-1600.png`, `05-spec-draft-r3-dark-1280.png` (sidebar
  empty next to REQ-1.8); in the full-page capture the panel sits ~2,000 px above REQ-1.8.
- Also: the hash scroll (`#REQ-1.8`) puts the requirement heading under the sticky top bar
  (no `scroll-margin-top`), so even the target is cut off.

### F2 – Bare keys everywhere; the user must click to learn what a link is

- Where: ADR chips in requirement headings (`SpecContentView`, `chip adr`), `LinkChips` on
  the decision page and in `DecisionTable`, `TaskLinks` in `CoveragePanel`, REQ list
  `· REQ-1.9, REQ-1.11` as plain text in `TaskBoard` (`components/tasks.tsx:197`), stale
  banner chips in `PlanPage` (not even links), task dependency lists.
- `REQ-1.11`, `ADR-7`, `TASK-3` carry no title, no status, no hint of content. To answer
  "what does ADR-7 decide for this requirement?" the user leaves the page, reads, and comes
  back (and loses the scroll position, F1).
- Evidence: `06-decisions-tab-dark-1280.png` (ADR-7 row: 7 chips), `21-full-decision-…`
  (`SPEC-1 REQ-1.11 REQ-1.9`, also sorted lexically, not numerically),
  `04-spec-coverage-…`, `10-plan-…`.

### F3 – Status is lost on the REQ → ADR edge

- Where: `getSpecTrace().requirements[].decisions` is `string[]`; `SpecContentView` renders
  every key with the same `chip adr` style.
- A **rejected**, **proposed** or **superseded** decision looks exactly like an accepted one
  on the requirement. For regulated customers this is the most dangerous variant: a reviewer
  reads "REQ-1.14 ↔ ADR-20" and assumes it is binding (ADR-20 is only proposed).
- The data to fix it is already in the same response (`SpecTrace.decisions` carries
  `status`), the UI just does not join it.

### F4 – "Projektweit" is not applied where it matters; three places, three rules

The same question "which decisions apply here?" gets different answers:

| Place                                          | Rule today                                       | Project-wide ADRs?          | Status filter       |
| ---------------------------------------------- | ------------------------------------------------ | --------------------------- | ------------------- |
| Spec sidebar "Entscheidungen" (`getSpecTrace`) | linked to the spec **or** one of its REQs        | only if linked to this spec | none (all statuses) |
| Trace panel (`getRequirementTrace`)            | linked to this REQ                               | no                          | none                |
| Task page (`getTaskTrace`)                     | linked to one of the task's REQs                 | **no**                      | none                |
| Context bundle (REQ-1.21)                      | accepted, related to REQs **+ all project-wide** | yes                         | accepted            |

- Evidence: `22-full-task-light-1280.png` shows "Entscheidungen – Keine." for TASK-2, while
  the agent bundle for the same task contains the 14 accepted project-wide ADRs (ADR-1 … ADR-16 without ADR-7, ADR-15). The human sees
  less context than the agent.
- On SPEC-2 the project-wide ADRs (all linked to `SPEC-1` in the sample) do not appear at
  all, although "Projektweit" (`scope.project`) promises "applies to all specs".
- The spec sidebar mixes 18 decisions in one flat, heavily wrapped list without grouping by
  scope or status (`01-spec-top-light-1600.png`).

### F5 – The "why" is never shown at the point of need

- Requirement, trace panel and task page show at most `ADR-n title [status]`
  (`DecisionMiniList`). The actual decision text ("Entscheidung") is only on the decision
  page, below context and options. `DecisionSummary` has no excerpt field, so no list can
  show it without N extra requests.
- A developer on TASK-3 ("Stale-Markierung") needs the three bullet points of ADR-15 right
  there; today it is two clicks and a context switch.

### F6 – The decision page hides its links and stops at the requirement

- Where: `DecisionPage`, section "Verknüpfungen" is the last section, after context,
  options, decision and consequences (`21-full-decision-light-1280.png`).
- Shown: bare `SPEC-1 REQ-1.11 REQ-1.9`. Not shown: requirement text, whether the REQ still
  exists in the latest approved revision, which tasks implement those requirements, whether
  they are done/evidenced. "Vice versa" of AC-1.8.2 is formally met but useless for an
  impact check ("if I supersede ADR-15, what is affected?").
- `origin.task` is rendered as text, not as a task link.

### F7 – Removed requirements and orphan links are invisible or misleading

- ADR-5 links REQ-1.26, which r2 removed. `getSpecTrace` returns REQ-1.26 as an "extra" key,
  but `SpecContentView` only renders requirements of the content, so the orphan link is
  shown nowhere on the spec page; the ADR chip still links to `…?req=REQ-1.26#REQ-1.26`,
  which lands on a page without that requirement (trace silently shows r1 text with no
  "removed" hint – `getRequirementTrace` falls back to the older revision).
- TASK-5 (`13-task-removed-req-light-1600.png`): the stale banner correctly says "entfernt",
  but "Anforderungen und Kriterien" below renders REQ-1.26 as a normal link with normal text;
  `TaskTraceView.requirements[].removed` is ignored by `LinkedRequirements`.

### F8 – Revision context is ambiguous

- The trace panel always reads the latest approved revision ("Stand Revision r2"), while the
  page may show draft r3 or old r1 (`?revision=`). A requirement new in a draft opens a trace
  with 404 or with another revision's text, without explanation.
- Task page: header "SPEC-1 r1", but requirement texts are from r2 (latest approved) without
  saying so (`22-full-task-light-1280.png`).

### F9 – Coverage view is not a traceability view

- `CoveragePanel` (`04-spec-coverage-dark-1280.png`): status per REQ/AC and task keys only.
  No decisions column, no task status/title, no evidence, AC keys not linked, and the full
  requirement text is repeated, so only ~3 requirements fit on a 900 px screen. There is no
  single place that answers "REQ × ADR × TASK × Nachweis" – which is exactly what an auditor
  of a regulated customer asks for.

### F10 – Linking only works from the decision side

- From a requirement you can only "Entscheidung vorschlagen" (new ADR). Linking an
  **existing** ADR requires: open ADR → scroll to bottom → "Verknüpfungen bearbeiten" → pick
  spec in a select → find the REQ in a checkbox list with clipped text (`LinkPicker`).
  Unlinking a wrong link from the requirement is impossible.

### F11 – Search cannot find keys

- `15-search-req-light-1600.png`: "REQ-1.8" → "Keine Treffer". Same for ADR/TASK keys
  (`websearch_to_tsquery` with `simple` config tokenises the key). Keys are the lingua
  franca of this tool (they appear in prose, commits, PRs); typing one must jump to it.

### F12 – Inconsistent vocabulary and keyboard gaps

- Same concept, four names: "Nachverfolgung" (trace panel), "Verknüpfungen" (decision),
  "Anforderungen und Kriterien" (task), "Abdeckung" (coverage).
- No keyboard path between requirements (`j`/`k`), no shortcut to open links of the focused
  requirement, `Esc` closes the trace panel only when focus is inside it and does not return
  focus to the requirement. Chips have no preview on focus.
- Keys mentioned in Markdown prose ("…changes REQ-1.2…") are not linked.

## 2. Design principles for traceability in SpecHub

1. **No bare key.** Every reference is a _RefChip_: type colour, key, short title, status.
   Hover or keyboard focus shows a _peek_ with the first lines. The key alone is only used
   where the title is already adjacent (page headings).
2. **One relation model, one panel.** Requirement, decision and task use the same
   _Verknüpfungen_ panel with the same section order:
   Spec/Anforderung → Akzeptanzkriterien → Entscheidungen → Aufgaben → Nachweise.
   What the agent gets in the context bundle, the human sees in this panel.
3. **Status is part of the link.** Accepted is solid, proposed is dashed, superseded is
   struck through with a pointer to the successor, rejected is hidden by default (one click
   away). Stale and removed are always visible next to the key, never only in a banner.
4. **The why next to the what.** Decisions are shown with a 1–3-line excerpt of their
   "Entscheidung" text wherever they are listed next to a requirement or task.
5. **Scope is explicit.** "Spec-bezogen" and "Projektweit" are separate groups. Project-wide
   accepted decisions appear on every requirement and task as "Gilt projektweit" (collapsed,
   with count), matching REQ-1.21.
6. **Revision honesty.** Every link view says which revision it refers to; if it differs from
   the revision on screen, it says so in one line.
7. **Links open where you are.** Panels open beside the object (sticky), never in a part of
   the page that is scrolled away; focus returns to the origin on close.
8. **Edit from either end.** A link can be created and removed from both the requirement and
   the decision (subject to the same permission rules).
9. **Dense and textual first.** Tables and chips before graphs. A graph is only added where a
   table cannot answer the question (not in this round).

## 3. Improved concept

Priorities: **P1** must (this round), **P2** should, **P3** could / later.
All UI strings are German catalogue keys (`i18n/de.ts`; English keys added to `en.ts` with
the same names). Existing permission rules (ADR-8, phase-2 link rules) are unchanged.

### Backend additions (small, additive)

| ID  | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Used by          | Prio |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---- |
| B1  | `DecisionSummary.excerpt: string` – plain-text first paragraph (or first list item block) of `decision`, Markdown stripped, max 280 chars, `…` when cut. Additive in REST, MCP output and OpenAPI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | P1.1, P1.2, P1.5 | P1   |
| B2  | `GET /api/v1/projects/:key/decisions/:adr/trace` → `DecisionTrace = { decision: DecisionSummary, specs: { key, title, latestApprovedRevision: number \| null }[], requirements: { key, spec, priority, text, revision, state: 'current' \| 'removed' \| 'draft_only' }[], tasks: TraceTask[] }`. `state`: `current` = in latest approved revision; `removed` = in an earlier approved revision but not the latest; `draft_only` = only in drafts. `text`/`revision` from the latest revision containing it. `tasks` = all tasks linking any of these requirements (same `tasksLinking`). Core `getDecisionTrace(ctx, projectKey, adrKey)`, permission `project.read`. MCP tool not required this round. | P1.4             | P1   |
| B3  | `RequirementTrace` gains `latestApprovedRevision: number \| null` and `state: 'current' \| 'removed' \| 'draft_only'` (same meaning as B2). Optional query `?revision=n`: texts and criteria from revision n (404 if REQ not in n).                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | P1.2, P1.6       | P1   |
| B4  | `TraceTask` gains `evidenceItems: { type: EvidenceType; url: string; label: string \| null }[]` (keep `evidence: number`). Also `plan: string`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | P1.2             | P1   |
| B5  | Search: if the trimmed query matches `^(SPEC\|REQ\|AC\|ADR\|TASK\|PLAN)-\d+(\.\d+){0,2}$` (case-insensitive), return the exact object as first hit (`rank` max), then normal full-text hits. Add hit types `criterion` (points to spec + anchor) and `plan` only for exact matches.                                                                                                                                                                                                                                                                                                                                                                                                                     | P1.7             | P1   |
| B6  | `GET …/specs/:spec/trace` gains nothing; the UI joins `requirements[].decisions` with `decisions[]` (status, title, excerpt from B1). Project-wide decisions are loaded client-side via existing `GET …/decisions?scope=project&status=accepted`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | P1.3, P1.5       | –    |

Everything else uses existing endpoints: `GET …/specs/:spec/trace`, `…/requirements/:req/trace`,
`…/specs/:spec/coverage`, `…/tasks?spec=`, `…/tasks/:task/trace`, `…/decisions?…`,
`PUT …/decisions/:adr/links` (If-Match).

---

### P1.1 RefChip and peek card (everywhere)

**What changes.** New component `components/refs.tsx`:
`<RefChip kind="req|ac|adr|task|plan|spec" refKey="ADR-15" title? status? state? />` and
`<PeekCard>`. Replaces `LinkChips`, `TaskLinks`, `TaskLinkChips`, the `chip adr` links in
`SpecContentView`, plain-text REQ lists in `TaskBoard`, the `<code className="chip">` in the
plan stale banner, dependency lists on the task page.

**Look.** `[ADR-15 · Stale-Regeln ✓]` – key in mono, title truncated to ~28 chars
(full title in `aria-label`), status glyph + colour:

| Kind/state                                   | Style                                          | Text (sr-only and peek)                  |
| -------------------------------------------- | ---------------------------------------------- | ---------------------------------------- |
| ADR accepted                                 | solid border `--accent`, ✓                     | „Angenommen“                             |
| ADR proposed                                 | dashed border, ◌                               | „Vorgeschlagen – noch nicht verbindlich“ |
| ADR superseded                               | struck-through key, muted, `→ ADR-n`           | „Abgelöst durch {key}“                   |
| ADR rejected                                 | muted, ✕ (hidden in REQ strips by default)     | „Abgelehnt“                              |
| TASK todo/in_progress/blocked/in_review/done | left bar in task status colour (same as board) | existing status labels                   |
| TASK stale                                   | amber dot                                      | „veraltet“                               |
| REQ/AC removed                               | red strike-through                             | „In r{n} entfernt“                       |
| REQ draft only                               | dotted border                                  | „Nur im Entwurf r{n}“                    |
| Evidence                                     | type icon (existing `EvidenceTypeTag`)         | label or host of URL                     |

Colours only via existing custom properties (`--accent`, `--ok`, `--danger`,
`--warn-border`, `--fg-muted`), verified in light and dark mode; status is never colour-only
(glyph + text).

**Peek card.** Opens on hover after 400 ms or on keyboard focus after 600 ms; `Esc` hides
it; leaving the chip hides it. Content by kind:

- ADR: key, title, status, scope ("Projektweit"/"Spec-bezogen"), `excerpt` (B1), decider and
  date, "Öffnen ↵".
- REQ: key, priority, first 3 lines of text, `n Kriterien · m Entscheidungen · k Aufgaben`,
  state (removed/draft-only).
- AC: key, text (3 lines), parent REQ chip.
- TASK: key, title, status, assignee, stale, evidence count, plan.

Data: peek fetches lazily with TanStack Query and shares the caches of the pages
(`['decision', key, adr]`, `['reqTrace', key, req]`, `['task', key, task]`); if the chip
already has title/status from the list response, those render immediately and the excerpt
loads. Max width 26 rem, positioned below/above with viewport flip.

**Keyboard.** Chips are links (`Tab` reachable). `Enter` follows. Peek is `role="tooltip"`
referenced via `aria-describedby`.

**Strings.**
`ref.peek.open` „Öffnen“, `ref.removedIn` „In r{n} entfernt“, `ref.draftOnly` „Nur im Entwurf r{n}“,
`ref.supersededBy` „Abgelöst durch {key}“, `ref.notBinding` „Vorgeschlagen – noch nicht verbindlich“,
`ref.counts` „{c} Kriterien · {d} Entscheidungen · {t} Aufgaben“, `ref.loading` „Lade …“,
`ref.notFound` „{key} nicht gefunden“.

**Acceptance criteria.**

- Given the decisions tab, when it renders ADR-7, then the links column shows chips with
  key **and** title for SPEC-1 and each REQ, sorted numerically (REQ-1.3 before REQ-1.11).
- Given a requirement linked to a proposed ADR, when the spec page renders, then the ADR chip
  is dashed and its accessible name contains „Vorgeschlagen“.
- Given keyboard focus on an ADR chip for 600 ms, then a peek with title, status, scope and
  excerpt appears; `Esc` hides it; `Enter` opens the decision.
- Given the plan board, then each task card shows its requirements as RefChips (links), not
  plain text; the stale banner's changed-requirement chips are links.
- Given dark mode, then all chip states meet WCAG AA contrast against `--bg` and `--bg-alt`.

### P1.2 Unified "Verknüpfungen" panel (replaces `TracePanel`)

**What changes.** New `components/LinksPanel.tsx` with three variants
(`subject: { kind: 'req', key } | { kind: 'adr', key } | { kind: 'task', key }`), used on the
spec page (REQ), decision page (ADR, P1.4) and task page (TASK, replaces the "Entscheidungen"
sub-list in `LinkedRequirements`).

**Layout on the spec page.**

- `.spec-layout` becomes `minmax(0,1fr) 22rem` when the panel is open (16 rem otherwise).
- The panel is `position: sticky; top: <topbar height + 0.5rem>; max-height: calc(100vh - …);
overflow: auto` and rendered **first** in the aside (above Review), so it is always in
  view next to the requirement. Review / decisions / revisions stay below.
- ≤ 1100 px: the panel becomes a right drawer (overlay, 26 rem, `role="dialog"`,
  `aria-modal="false"`), page content stays scrollable.
- Opening does **not** move focus to the panel; it announces via `aria-live="polite"`
  („Verknüpfungen von REQ-1.8 geöffnet“). `l` or `Tab` moves into it (see keyboard).
- The active requirement gets the existing `.requirement.active` outline and stays in view.

**Sections (same order for every subject; empty sections collapse to one muted line).**

1. Header: RefChip of the subject (no link for itself), priority/status, revision line:
   „Stand r2 (zuletzt freigegeben)“; if the page shows another revision:
   „Angezeigt wird r3 (Entwurf). Verknüpfungen beziehen sich auf r2.“
2. _Anforderung_ (REQ: text collapsed to 4 lines with „mehr“; ADR/TASK: list of REQ chips with
   first line of text).
3. _Akzeptanzkriterien_: AC chips with coverage status per AC (from coverage view), each
   with the tasks that link it.
4. _Entscheidungen_, grouped:
   - „Verknüpft (angenommen)“ – each: RefChip + excerpt (B1), 2 lines.
   - „Vorgeschlagen“ – dashed chips + excerpt; badge „nicht verbindlich“.
   - „Gilt projektweit“ – accepted, scope project, **not** already listed; collapsed by
     default with count („Gilt projektweit (14)“); expanded shows chip + title only.
   - „Abgelöst / abgelehnt“ – collapsed, count only.
   - Actions (contributor+): „Entscheidung vorschlagen“ (existing propose path),
     P2: „Bestehende verknüpfen …“ (P2.2).
5. _Aufgaben_: task chips with status, stale, plan; done tasks first sorted by status
   (in_review, in_progress, blocked, todo, done).
6. _Nachweise_: flattened `evidenceItems` (B4) of those tasks: type icon, label/URL (external
   link, `rel="noopener noreferrer"`), task chip. Empty: „Noch kein Nachweis.“

**Data.** REQ: `requirementTrace` (+B3, +B4) and coverage (already cached on spec page) for AC
status; project-wide via `decisions?scope=project&status=accepted`. TASK: `taskTrace`
(+project-wide list). ADR: B2.

**Edge states.**

- Superseded ADR in "Verknüpft": shown in the „Abgelöst / abgelehnt“ group with
  „→ ADR-n“ chip; if the successor is not linked to this REQ, a hint
  „Nachfolger ADR-n ist nicht mit REQ-x verknüpft“ (contributor+ sees „verknüpfen“ in P2).
- Removed REQ (`state: 'removed'`): header warning „REQ-1.26 ist in r2 entfernt. Gezeigt
  wird der Text aus r1.“; tasks/decisions still listed (they are the orphans to clean up).
- Draft-only REQ: „REQ-1.29 gibt es nur im Entwurf r3. Aufgaben und Abdeckung entstehen erst
  nach der Freigabe.“; decisions section works (links to draft REQs are valid).
- Stale task: amber chip; tooltip from `staleChanges` („REQ-1.8 geändert“).
- Loading: skeleton lines; error: existing `ErrorBox` with retry.

**Keyboard.** `l` toggles the panel for the focused requirement (or the one in `?req=`);
inside the panel `Tab` cycles, `Esc` closes **from anywhere on the page** while open and
returns focus to the requirement heading button. The URL keeps `?req=` (shareable).

**Strings.**
`links.panelTitle` „Verknüpfungen von {key}“, `links.opened` „Verknüpfungen von {key} geöffnet“,
`links.revisionNote` „Stand r{n} (zuletzt freigegeben)“,
`links.revisionMismatch` „Angezeigt wird r{shown} ({status}). Verknüpfungen beziehen sich auf r{n}.“,
`links.section.requirement` „Anforderung“, `links.section.criteria` „Akzeptanzkriterien“,
`links.section.decisions` „Entscheidungen“, `links.section.tasks` „Aufgaben“,
`links.section.evidence` „Nachweise“, `links.group.linked` „Verknüpft (angenommen)“,
`links.group.proposed` „Vorgeschlagen“, `links.group.project` „Gilt projektweit ({n})“,
`links.group.inactive` „Abgelöst / abgelehnt ({n})“, `links.notBinding` „nicht verbindlich“,
`links.noEvidence` „Noch kein Nachweis.“, `links.noTasks` „Keine Aufgabe deckt das ab.“,
`links.noDecisions` „Keine verknüpfte Entscheidung.“, `links.removedReq` „{key} ist in r{n} entfernt. Gezeigt wird der Text aus r{m}.“,
`links.draftOnlyReq` „{key} gibt es nur im Entwurf r{n}. Aufgaben und Abdeckung entstehen erst nach der Freigabe.“,
`links.successorUnlinked` „Nachfolger {adr} ist nicht mit {req} verknüpft.“,
`links.more` „mehr“, `links.less` „weniger“.
Rename `trace.title` usages; `spec.traceOpen` becomes „Verknüpfungen von {key} anzeigen (l)“.

**Acceptance criteria.**

- Given SPEC-1 scrolled to REQ-1.11, when the user clicks the REQ-1.11 key, then the panel
  is visible in the viewport next to REQ-1.11 without scrolling, and REQ-1.11 stays visible.
- Given the panel is open, when the user presses `Esc` with focus in the main content, then
  the panel closes and focus is on the REQ-1.11 key button.
- Given REQ-1.11 linked to ADR-7 and ADR-15 (accepted), then both appear under „Verknüpft
  (angenommen)“ with a non-empty excerpt; project-wide accepted ADRs appear collapsed under
  „Gilt projektweit (n)“ and are not duplicated.
- Given TASK-1 done with two evidence entries linking REQ-1.12, when the panel for REQ-1.12
  is open, then „Nachweise“ lists both with type and label, each linking to its URL.
- Given the page shows draft r3, then the panel shows the revision mismatch line.
- Given viewport width 1024 px, then the panel opens as an overlay drawer and the content
  behind remains scrollable.

### P1.3 Link strip on each requirement (spec content)

**What changes.** In `SpecContentView`, the `h3` of each requirement keeps key, priority and
comment marker; ADR chips move out of the heading into one compact line under the text:

```
REQ-1.11 [Muss]                                                  Kommentieren
When a new spec revision is approved, the system marks …
↳ Entscheidungen  [ADR-7 Unveränderliche Rev… ✓] [ADR-15 Stale-Regeln ✓]
  Aufgaben  [TASK-3 ▌Offen] · Abdeckung: abgedeckt · Nachweise 0      Verknüpfungen (l) ›
```

- Entscheidungen: only accepted + proposed (dashed); superseded/rejected not shown (count in
  panel). If none: muted „keine Entscheidung“ (no chip).
- Aufgaben + coverage status: from `coverage` (only when the shown revision is the latest
  approved; otherwise the line says „Abdeckung nur für r{n}“ linking there).
- Clicking „Verknüpfungen ›“ or the key opens P1.2.
- AC rows get a tiny coverage dot + task chips at the right (same data).

**Data.** `specTrace` joined with `specTrace.decisions` (status/title/excerpt), `coverage`,
`tasks?spec=SPEC-1` (titles/status for task chips). No backend change except B1.

**Edge.** Orphan links: after the last requirement a block
„Verknüpfungen zu entfernten Anforderungen“ lists each `specTrace.requirements` key that is
not in the shown content: `REQ-1.26 (in r2 entfernt) ← ADR-5, TASK-5`. Hidden when empty.

**Strings.** `spec.strip.decisions` „Entscheidungen“, `spec.strip.none` „keine Entscheidung“,
`spec.strip.tasks` „Aufgaben“, `spec.strip.coverage` „Abdeckung: {status}“,
`spec.strip.coverageOnly` „Abdeckung nur für r{n}“, `spec.strip.evidence` „Nachweise {n}“,
`spec.strip.open` „Verknüpfungen“, `spec.orphans.title` „Verknüpfungen zu entfernten Anforderungen“,
`spec.orphans.hint` „Diese Anforderungen gibt es in r{n} nicht mehr. Entscheidungen und Aufgaben bitte lösen oder umstellen.“

**Acceptance criteria.**

- Given REQ-1.14 linked to ADR-8 (accepted) and ADR-20 (proposed), then the strip shows
  ADR-8 solid and ADR-20 dashed with „Vorgeschlagen“ in its accessible name.
- Given a rejected ADR linked to REQ-x, then it is not shown in the strip.
- Given r2 removed REQ-1.26 which ADR-5 and TASK-5 link, then the orphan block lists
  REQ-1.26 with ADR-5 and TASK-5 chips.
- Given the user views r1 (superseded), then the strip shows „Abdeckung nur für r2“ instead
  of coverage numbers.

### P1.4 Decision page: "Betrifft" on top + Verknüpfungen panel

**What changes in `DecisionPage`.**

- Header `dl.meta` gets a row **„Betrifft“**: spec chips + REQ chips (with titles, numeric
  sort) – max 6, then „+{n} weitere“. Scope row reads „Projektweit – gilt für alle Specs“ or
  „Spec-bezogen“.
- A right aside (same grid as spec page, 22 rem, sticky) shows `LinksPanel` for the ADR:
  affected requirements with first text line and state (current/removed/draft-only),
  their criteria count, the tasks implementing them (status, stale, evidence count),
  evidence. Section title „Auswirkung“ above tasks: „{t} Aufgaben, davon {d} erledigt,
  {s} veraltet“.
- The bottom section "Verknüpfungen" stays as the **edit** place (`LinkPicker`), title
  „Verknüpfungen bearbeiten“; read-only chips there are removed (duplicate).
- `origin.task` rendered as a TASK RefChip if it parses as a task key.
- Superseded ADR: existing warn box gets the successor RefChip with excerpt.

**Data.** B2.

**Edge.** Linked REQ removed: chip red-struck „In r2 entfernt“ and a hint for maintainers
„Verknüpfung prüfen“. No links: „Noch nicht mit Anforderungen verknüpft.“ (+ edit button).

**Strings.** `decision.affects` „Betrifft“, `decision.more` „+{n} weitere“,
`decision.scopeProjectLong` „Projektweit – gilt für alle Specs“,
`decision.impact` „Auswirkung“, `decision.impactSummary` „{t} Aufgaben, davon {d} erledigt, {s} veraltet“,
`decision.noLinks` „Noch nicht mit Anforderungen verknüpft.“, `decision.checkLink` „Verknüpfung prüfen“,
`decision.editLinksTitle` „Verknüpfungen bearbeiten“.

**Acceptance criteria.**

- Given ADR-15, then above the fold at 1280×900 the user sees „Betrifft: SPEC-1, REQ-1.9 …,
  REQ-1.11 …“ (numeric order) and, in the aside, TASK-3 with its status.
- Given ADR-5 linking REQ-1.26 removed in r2, then the REQ-1.26 chip shows „In r2 entfernt“.
- Given `GET …/decisions/ADR-15/trace`, then the response contains `requirements[].state`
  and `tasks[]` linking REQ-1.9 or REQ-1.11 (core unit test + REST test).

### P1.5 Scope and status made consistent (spec sidebar, task page)

**What changes.**

- Spec sidebar „Entscheidungen“ (`SpecPage`) becomes grouped with counts, compact rows
  (chip + title, one line, ellipsis):
  „Spec-bezogen (n)“, „Projektweit (n)“, „Vorgeschlagen (n)“, „Abgelöst / abgelehnt (n)“
  (last one collapsed). Project-wide = accepted scope project from
  `decisions?scope=project&status=accepted` (so SPEC-2 shows them too).
- Task page: „Entscheidungen“ in `LinkedRequirements` replaced by the panel's decision
  section (linked with excerpt + „Gilt projektweit (n)“ collapsed). This makes the task page
  equal to what `get_context_bundle` gives the agent; add a line „Entspricht dem Kontext für
  Agenten“ with the existing copy-context action if present (phase 5).
- `DecisionTable`: scope cell shows an icon + label; rows with status superseded/rejected
  are muted (already) and the links column uses RefChips limited to 4 + „+n“.

**Strings.** `decisions.group.spec` „Spec-bezogen ({n})“, `decisions.group.project` „Projektweit ({n})“,
`decisions.group.proposed` „Vorgeschlagen ({n})“, `decisions.group.inactive` „Abgelöst / abgelehnt ({n})“,
`task.contextHint` „Entspricht dem Kontext für Agenten“.

**Acceptance criteria.**

- Given TASK-2 linking only REQ-1.8 (no ADR linked) and 14 accepted project-wide ADRs, then
  the task page shows „Keine verknüpfte Entscheidung.“ **and** „Gilt projektweit (14)“.
- Given SPEC-2, then the sidebar lists the project-wide accepted ADRs under „Projektweit“.
- Given a superseded ADR linked to SPEC-1, then it appears only under „Abgelöst / abgelehnt“.

### P1.6 Removed, stale and revision states made explicit

- Task page `LinkedRequirements`: use `removed` from `TaskTraceView`: chip struck through,
  text muted, label „In r{n} entfernt – vor dem Umstellen lösen“; header `Spec` row adds
  „Texte aus r{latest}“ when `trace.revision !== task.revision`.
- Plan page stale banner and task board: REQ chips as RefChips with state.
- Spec page: `scroll-margin-top` on `.requirement`, `.criterion` (top bar height + 0.5 rem)
  so hash navigation shows the heading.

**Strings.** `task.removedReq` „In r{n} entfernt – vor dem Umstellen lösen“,
`task.textsFrom` „Texte aus r{n}“.

**Acceptance criteria.**

- Given TASK-5 linking REQ-1.26 (removed in r2), then the requirement block shows the removed
  style and label, and its link does not pretend the REQ exists (opens the spec with the
  orphan block focused, `#orphans`).
- Given navigation to `…/SPEC-1#REQ-1.8`, then the REQ-1.8 heading is fully visible below the
  top bar (Playwright: bounding box top ≥ top-bar height).

### P1.7 Key search (B5)

- Search box: when the query is a key, the first option is „Gehe zu {key}“ with the RefChip
  (title, status); `Enter` opens it. REQ → spec with panel open (`?req=`), AC → spec
  `#AC-…`, ADR/TASK/PLAN/SPEC → their pages.
- Requirement hits show the spec key and the count of linked decisions (from hit payload if
  cheap, else omitted – not required).

**Strings.** `search.goto` „Gehe zu {key}“, `search.group.task` „Aufgaben“ (if missing),
`search.group.criterion` „Akzeptanzkriterien“.

**Acceptance criteria.**

- Given the query `REQ-1.8` (also `req-1.8`), then the first result is REQ-1.8 and `Enter`
  opens SPEC-1 with the Verknüpfungen panel for REQ-1.8.
- Given `ADR-15`, `TASK-2`, `AC-1.8.2`, then each is the first result.
- Given `REQ-9.9` (non-existent), then „Keine Treffer für „REQ-9.9“.“ is shown.

### P1.8 Keyboard flow and vocabulary

| Key            | Context                                | Action                                                           |
| -------------- | -------------------------------------- | ---------------------------------------------------------------- |
| `j` / `k`      | spec content                           | focus next / previous requirement key button (scrolls into view) |
| `l`            | spec content, task page, decision page | toggle Verknüpfungen panel for focused/active object             |
| `Esc`          | panel open                             | close panel, focus back to origin                                |
| `Enter`        | on a chip                              | open target                                                      |
| (focus 600 ms) | on a chip                              | peek                                                             |

Register in `useShortcuts` (shows in `?` overlay). Strings:
`shortcuts.nextReq` „Nächste Anforderung“, `shortcuts.prevReq` „Vorherige Anforderung“,
`shortcuts.links` „Verknüpfungen ein-/ausblenden“.

Vocabulary (apply everywhere): **Verknüpfungen** = the panel/relations; **Abdeckung** = the
coverage status; **Nachweise** = evidence; „Nachverfolgung“ is retired.
`task.links` becomes „Anforderungen und Kriterien“ (unchanged) but the panel heading is
„Verknüpfungen von TASK-n“.

Acceptance: Given the spec page, when pressing `j` three times and then `l`, then the panel
for the third requirement opens and the shortcut overlay (`?`) lists `j`, `k`, `l`.

---

### P2.1 Traceability matrix (coverage tab, compact mode)

Coverage tab gets a toggle „Liste | Matrix“ (`role="radiogroup"`). Matrix = one row per REQ
(AC rows expandable with `→`/`←`), columns: Anforderung (key + title line), Priorität,
Abdeckung, Entscheidungen (chips), Aufgaben (chips), Nachweise (count, peek lists them).
Filters (checkbox chips): „ohne Entscheidung“, „ohne Aufgabe“, „ohne Nachweis“, „veraltet“,
„nur Muss“. Export „Als CSV“ (client-side, columns as shown + URLs of evidence; filename
`SPEC-1-r2-rueckverfolgung.csv`). Arrow keys move between cells; `Enter` opens the chip.
Data: coverage + specTrace + tasks list + B4 (evidence via requirement traces only on demand,
or add `evidenceItems` to coverage rows – decide at implementation; prefer one call).
Acceptance: Given filter „ohne Entscheidung“ + „nur Muss“, then only must-requirements with
no accepted linked ADR remain; CSV contains exactly those rows.

### P2.2 Link an existing decision from the requirement

In the panel's decision section: „Bestehende verknüpfen …“ opens a combobox (type key or
title, list of decisions with status). Selecting calls `PUT …/decisions/:adr/links` with the
ADR's current specs + this REQ (+ spec if missing) and `If-Match`. Each linked ADR row gets
„Verknüpfung lösen“ (confirm). Permission: proposed ADR contributor+, accepted ADR
maintainer+ (server enforces; UI hides by role). 412 → existing conflict message.
Strings: `links.linkExisting` „Bestehende verknüpfen …“, `links.unlink` „Verknüpfung lösen“,
`links.confirmUnlink` „Verknüpfung {adr} ↔ {req} lösen?“, `links.linkAudited`
„Änderungen an angenommenen Entscheidungen werden protokolliert.“
Acceptance: Given a maintainer on REQ-1.8, when linking ADR-7, then ADR-7 appears under
„Verknüpft“ and on ADR-7's page under „Betrifft“; the audit log has the link change.

### P2.3 Create a task from the requirement

Panel „Aufgaben“: „Aufgabe anlegen“ → plan page of the newest non-stale plan of this spec
with the create form open and REQ preselected (`?newTask=1&req=REQ-1.8`); if no plan:
„Plan anlegen“ (existing path). Strings: `links.newTask` „Aufgabe anlegen“, `links.noPlan`
„Noch kein Plan für diese Spec.“

### P2.4 Keys in Markdown prose become RefChips

`Markdown` renderer: plain-text tokens matching the key pattern (outside code) are rendered
as compact RefChips (no title, peek on hover/focus). Applies to spec, decision, task text.

### P2.5 Breadcrumbs with titles and origin

Breadcrumbs show titles on hover and, when arriving from a panel link, a back chip
„← zurück zu REQ-1.8“ (`location.state.from`), restoring `?req=` and scroll position.

## 4. Low-fidelity mockups

### 4.1 Spec page, requirement with panel open (≥ 1280 px)

```
SpecHub  Projekte  Meine Reviews  [Suchen … (/)]                    Schema  EN  Lea  Abmelden ?
---------------------------------------------------------------------------------------------------
Projekte / SPECHUB / SPEC-1                                 | ┌ Verknüpfungen von REQ-1.11 ──── × ┐
SPEC-1 SpecHub – spec-driven development hub   r2 Freigeg.  | │ REQ-1.11  Muss   Stand r2         │
[Inhalt] [Abdeckung]                                        | │ When a new spec revision is …mehr │
                                                            | │ Akzeptanzkriterien                │
┃REQ-1.11 [Muss]                            Kommentieren    | │  AC-1.11.1 ● abgedeckt  TASK-3    │
┃When a new spec revision is approved, the system marks …   | │  AC-1.11.2 ○ nicht abgedeckt      │
┃↳ Entscheidungen [ADR-7 Unveränderl… ✓][ADR-15 Stale-R… ✓] | │ Entscheidungen                    │
┃  Aufgaben [▌TASK-3 Offen] · Abdeckung: abgedeckt          | │  Verknüpft (angenommen)           │
┃  · Nachweise 0                        Verknüpfungen (l) › | │  [ADR-7 ✓] Immutable revisions    │
┃  Akzeptanzkriterien                                       | │   „Revisions are immutable; …“    │
┃   AC-1.11.1 ● [TASK-3]  Given a task linked to REQ-1.2 …  | │  [ADR-15 ✓] Stale rules           │
┃   AC-1.11.2 ○           Given a task linked only to …     | │   „On approval of revision N, …“  │
                                                            | │  ▸ Gilt projektweit (14)          │
REQ-1.12 [Muss]                                             | │  ▸ Abgelöst / abgelehnt (0)       │
…                                                           | │  + Entscheidung vorschlagen       │
                                                            | │ Aufgaben                          │
                                                            | │  [▌TASK-3 Offen] PLAN-1           │
                                                            | │ Nachweise                         │
                                                            | │  Noch kein Nachweis.              │
                                                            | └───────────────────────────────────┘
                                                            |  Review …  Entscheidungen …
```

### 4.2 Peek card on an ADR chip

```
 [ADR-15 Stale-Regeln ✓]
 ┌─────────────────────────────────────────────┐
 │ ADR-15  Rules for stale plans and tasks      │
 │ Angenommen · Spec-bezogen · mupf-dev 09.12.  │
 │ On approval of revision N, every plan bound  │
 │ to an earlier revision of the spec is marked │
 │ stale. A task is stale if …                  │
 │ Betrifft REQ-1.9, REQ-1.11       Öffnen ↵    │
 └─────────────────────────────────────────────┘
```

### 4.3 Decision page

```
Projekte / SPECHUB / Entscheidungen / ADR-15
ADR-15 Rules for stale plans and tasks  [Angenommen]          | ┌ Verknüpfungen von ADR-15 ───────┐
Geltungsbereich  Spec-bezogen                                 | │ Betroffene Anforderungen        │
Betrifft         [SPEC-1 SpecHub …] [REQ-1.9 A plan belongs…] | │  [REQ-1.9]  A plan belongs to … │
                 [REQ-1.11 When a new spec revision …]        | │  [REQ-1.11] When a new spec …   │
Herkunft         claude (Agent) · [TASK-…]                    | │ Auswirkung                      │
Entschieden von  mupf-dev · 09.12.2026                        | │  1 Aufgabe, 0 erledigt,         │
[Markdown exportieren] [Verlauf]                              | │  0 veraltet                     │
Kontext …                                                     | │  [▌TASK-3 Offen]                │
Entscheidung …                                                | │ Nachweise                       │
Konsequenzen …                                                | │  Noch kein Nachweis.            │
Verknüpfungen bearbeiten  (Maintainer)                        | └─────────────────────────────────┘
```

### 4.4 Task page (decisions consistent with the agent bundle)

```
TASK-2 Entscheidungen mit Anforderungen verknüpfen  [In Arbeit] [veraltet]
Plan [PLAN-1 Rückverfolgbarkeit umsetzen]   Spec [SPEC-1 r1] · Texte aus r2
⚠ Die Aufgabe ist veraltet … [Auf aktuelle Revision r2 umstellen]
Anforderungen und Kriterien
  [REQ-1.8 Muss] Decisions link to specs …
     [AC-1.8.1] Given an agent proposes …
Entscheidungen
  Keine verknüpfte Entscheidung.
  ▸ Gilt projektweit (14)          ← expands to ADR chips with titles
Nachweise (1) …
```

### 4.5 Coverage – Matrix mode (P2.1)

```
Abdeckung  Revision [r2 ▾]  (•) Liste ( ) Matrix   Filter: [ohne Entscheidung] [ohne Aufgabe]
                                                           [ohne Nachweis] [veraltet] [nur Muss]
 Anforderung              Prio  Abdeckung      Entscheidungen        Aufgaben            Nachw.
 REQ-1.8 Decisions link…  Muss  ◐ abgedeckt    –                     [TASK-2 ▌In Arbeit⚠] 1
 REQ-1.9 A plan belongs…  Muss  ◐ abgedeckt    [ADR-15 ✓]            [TASK-3 ▌Offen]      0
 REQ-1.12 A coverage …    Muss  ● mit Nachweis –                     [TASK-1 ▌Erledigt]   2
 REQ-1.14 Reviews …       Muss  ○ nicht abg.   [ADR-8 ✓][ADR-20 ◌]   –                    –
                                                                        [Als CSV exportieren]
```

## 5. Out of scope / later (P3)

- Relationship graph (node-link view per spec or per ADR). Only if users still miss the
  overview after P1/P2; the matrix answers the audit question better and is accessible.
- Decision ↔ acceptance-criterion links (data model change).
- Impact preview before superseding/rejecting an ADR ("these 4 tasks and 2 REQs are
  affected") as a confirm dialog – builds on B2, small, but needs product decision.
- Matrix export as signed PDF / audit package for regulated customers (with audit hash).
- Cross-spec and cross-project (workspace catalogs, SPEC-2) traceability views.
- Bulk relinking of orphan links after a revision (wizard „Verknüpfungen bereinigen“).
- Saved filters / "my uncovered must requirements" dashboard.

## 6. Implementation notes for the next agent

- Order: B1, B3, B4 (core + REST + OpenAPI + tests) → RefChip/Peek → LinksPanel → spec
  strip/orphans → decision page (B2) → task page/sidebar grouping → search (B5) →
  keyboard/vocabulary. Update `docs/contracts/phase2.md`/`phase4.md` "UI notes" with the
  additive fields.
- Keep `TracePanel` export name as a thin wrapper around `LinksPanel` until all callers move.
- Tests: Vitest for join helpers (`decisionGroups(trace, projectWide)`, `refState()`), and
  Playwright scenarios mirroring the acceptance criteria above; reuse
  [`capture-shots.mjs`](capture-shots.mjs) seeding (approve r1, plan + 5 tasks, r2 removes
  REQ-1.26) as fixture.
- Every new string goes to `de.ts` and `en.ts` (type check enforces it, ADR-5).

## 7. Implementation notes (P1 round)

Implemented: B1–B5 and P1.1–P1.8. P2/P3 are not part of this round.

- **Keyboard: `j` / `J` instead of `j` / `k`.** Since phase 5, `k` copies the agent context
  ("Kontext für Agenten kopieren") on spec and task pages. Requirement navigation therefore
  uses `j` (next) and `J` = Shift+j (previous). `[`/`]` were rejected: on German keyboards
  they need AltGr, which the shortcut handler ignores (Ctrl/Alt are reserved). The `?` overlay
  lists `j`, `⇧ j` („Umschalt + j“) and `l`; `l` toggles the Verknüpfungen panel on spec,
  task and decision pages; `Esc` closes the spec panel from anywhere and returns focus to the
  requirement key.
- **Components.** `components/refs.tsx` (`RefChip`, peek card, `DecisionChips`, `TaskChips`),
  `components/LinksPanel.tsx` (`RequirementLinksPanel`, `DecisionLinksPanel`,
  `DecisionGroupsView`); pure helpers in `lib/refs.ts` (chip model, routes, excerpt) and
  `lib/links.ts` (decision groups, bundle consistency, strip, orphans, `j`/`J`).
  `pages/spec/TracePanel.tsx` stays as thin wrapper.
- **One rule for applicable decisions.** Linked accepted + accepted project-wide
  (`decisions?scope=project&status=accepted`), the same rule as the context bundle; a Vitest
  test checks task page groups against the bundle rule. Linked project-wide decisions appear
  once, under their link status.
- **Spec sidebar** order: Spec-bezogen, Projektweit (expanded), Vorgeschlagen, Abgelöst /
  abgelehnt (collapsed).
- **Decision page**: „Betrifft“ uses `GET …/decisions/:adr/trace`; the aside shows affected
  requirements, „Auswirkung“, tasks and evidence. Criteria counts per affected requirement are
  not shown (B2 has no criteria; not worth an extra request per requirement).
- **Board cards** are now a `div` with the task link plus requirement chips (no nested links);
  the chips of the active card are in the tab order.
- **Search**: the exact key hit is rendered as group „Schlüssel“ with „Gehe zu {key}“; ADR/TASK
  status is not in the hit payload, so the chip there shows key and title only.
- **Fixes outside the concept**: response schemas for the solo-mode fields (`approvalMode`,
  approval details) and the approve route, which `main` was missing (type check/OpenAPI test).
- **Screenshots** after the round: [`shots/after/`](shots/after/); `capture-shots.mjs` with
  `AFTER=1 ONLY_AFTER=1` takes them and checks the P1 acceptance criteria (PASS/FAIL lines).
