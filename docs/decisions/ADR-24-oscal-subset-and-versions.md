---
id: ADR-24
title: OSCAL subset, pinned versions and mapping of the NIST and BSI catalogs
status: Accepted
scope: spec
specs: [SPEC-2]
requirements: [REQ-2.7, REQ-2.8, REQ-2.17, REQ-2.6]
decider: mupf-dev
date: 2026-12-10
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-24: OSCAL subset, pinned versions and mapping of the NIST and BSI catalogs

## Context

ADR-18 chose OSCAL but left the version and subset open. Checked on 2026-12-09: the latest
OSCAL release is v1.2.3 (usnistgov/OSCAL, published 2026-08-07, a patch release; v1.2.0
added the control mapping model). NIST SP 800-53 Rev 5.2.0 in usnistgov/oscal-content
(`nist.gov/SP800-53/rev5/json/NIST_SP-800-53_rev5_catalog.json`, commit f0de6d8 of
2026-10-22) declares `oscal-version` 1.2.3. The BSI Stand-der-Technik-Bibliothek
(`control_layer/Grundschutz++/Grundschutz++-resolved_catalog.json`, commit 685defc of
2026-12-08, CC BY-SA 4.0) declares 1.1.3; its mapping collections declare 1.2.2.

## Options

### Full OSCAL object model

**Pros**

- Lossless for every field.

**Cons**

- Large; profiles, SSPs and assessment models are out of scope for SPEC-2.

### Catalog subset only, drop unknown fields

**Pros**

- Small model.

**Cons**

- Export loses parameters, assessment parts and back matter; round-trips are not faithful.

### Modelled subset plus opaque passthrough (chosen)

**Pros**

- The domain model stays small; export re-emits what was imported.

**Cons**

- Passthrough data is not editable in SpecHub.

## Decision

- Import accepts OSCAL catalog JSON with `oscal-version` 1.0.0 to 1.2.x (resolved catalogs
  only; profiles must be resolved before import). Other major versions are rejected with a
  hint. Export writes `oscal-version` 1.2.3 and must validate against the official v1.2.3
  `oscal_catalog_schema.json` and `oscal_component_schema.json`.
- Modelled: metadata (title, version, last-modified, published, links, props), groups
  (nested; id, class, title), controls (nested; id, class, title, `label` prop, statement and
  guidance parts flattened to Markdown, links, props, `status: withdrawn`). All other fields
  of a group, control or the catalog (params, other parts, back matter) are kept as opaque
  JSON and re-emitted unchanged. Parameter insertions `{{ insert: param, id }}` stay in the
  stored text and are rendered with the parameter label or values.
- NIST SP 800-53: families are groups (`class: family`, 20); base controls and enhancements
  are controls and nested controls (1196 in total, 182 withdrawn and hidden from
  subscription by default); the display label is the `label` prop without class (`AC-1`);
  assessment parts (`assessment-objective`, `assessment-method`) are passthrough.
- BSI Grundschutz++: two group levels (20 practices such as `GC`, then groups such as
  `GC.1`), 1001 controls including nested ones (`GC.3.1.1`); the `alt-identifier` prop (UUID)
  is the secondary match key when an ID changes between editions; `sec_level`,
  `effort_level`, `tags` and the protection-goal props are kept as props and offered as
  filters. `metadata.version` is a timestamp and is used as edition. The licence CC BY-SA
  4.0 is stored in the catalog source.
- The SoA export is an OSCAL component definition: one component per project, one control
  implementation per subscribed catalog revision, one implemented requirement per control;
  SpecHub fields are props in namespace `urn:spechub:oscal` (`applicability`, `scope`,
  `requirement`, `justification`, `deviation-owner`, `deviation-deadline`).
- The OSCAL control mapping model and profile resolution are not supported in phase 7.

## Consequences

- Tests run against the real NIST and BSI files and the v1.2.3 schemas stored as fixtures.
- Raising the pinned version needs a new ADR with a fresh check of both sources.
