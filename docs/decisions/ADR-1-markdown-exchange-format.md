---
id: ADR-1
title: Markdown exchange format for specs and decisions
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.22, REQ-1.2, REQ-1.3, REQ-1.4, REQ-1.7]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-1: Markdown exchange format for specs and decisions

## Context

Specs and decisions must round-trip losslessly as Markdown with YAML front matter
(REQ-1.22), and the files in `docs/specs` and `docs/decisions` are written in exactly this
format before the tool exists. The format must be parseable without ambiguity and readable
in any Git forge.

## Options

### Free Markdown with heuristic parsing

Headings and IDs are detected heuristically.

**Pros**

- Very forgiving for hand-written files.

**Cons**

- Not lossless; ambiguity between content and structure.

### Strict structure via fixed headings (chosen)

Front matter holds metadata; fixed level-2 headings mark sections; level-3 headings
`### REQ-<s>.<n> [Must|Should|Could]` start requirements; level-4 headings
`#### AC-<s>.<r>.<n>` start acceptance criteria of the preceding requirement.

**Pros**

- Deterministic parse and render; diff-friendly; readable on any forge.

**Cons**

- Section content must not use level-2 headings itself (level 3+ inside free sections is
  allowed except in the requirements section).

### JSON/YAML only

**Pros**

- Trivial to parse.

**Cons**

- Violates "Markdown is the content format"; poor review experience.

## Decision

Strict structure with fixed headings.

Spec front matter: `id, title, revision, status, owner, tags, based_on, approved_at,
approved_by`. Sections in fixed order with canonical English headings: `Context and
Problem`, `Goals`, `Non-Goals`, `Requirements`, `Constraints`, `Open Questions`.
Acceptance criteria are nested under their requirement inside `Requirements` (they belong
to exactly one requirement); the UI still shows them as their own section.

ADR front matter: `id, title, status, scope, specs, requirements, decider, date, origin,
supersedes, superseded_by`. Sections: `Context`, `Options` (each option a level-3 heading
with optional description and `**Pros**` / `**Cons**` bullet lists), `Decision`,
`Consequences`.

Rendering is canonical (normalised whitespace, one blank line between blocks, LF line
endings), so export → import → export is byte-identical. Project-specific fields that change
on import into another project (none at present) would be documented here.

Canonical details:

- Front matter keys appear in the order listed above. Lists and `origin` use flow style
  (`[a, b]`, `{kind: …}`). A scalar is written plain if YAML reads it back as the same
  string (inside flow collections additionally without `,[]{}`), otherwise as a
  double-quoted JSON string. Timestamps (`approved_at`) are ISO 8601 UTC with milliseconds
  and therefore quoted; `date` is a plain `YYYY-MM-DD`.
- Spec sections are always present, also when empty (heading only). In ADRs `Context`,
  `Options` and `Consequences` are optional and omitted when empty; `Decision` is always
  present. An option's description precedes its `**Pros**` and `**Cons**` lists.
- Section text is stored without trailing whitespace and surrounding blank lines.

Import rules: importing a spec file creates a new spec in the target project and keeps the
`SPEC-<n>` number (a conflict if the number is taken), the revision number, status,
`based_on`, `approved_at` and `approved_by`, and all requirement and criterion numbers. The
project and spec counters continue after the highest imported numbers. The importing user
becomes the revision author.

Answered question objects are not part of the export in this version; the free-text `Open
Questions` section is.

## Consequences

- Parser and renderer live in the core package and are tested with property-style
  round-trip tests over all files in `docs/`.
- Canonical headings are English independent of the UI language.
