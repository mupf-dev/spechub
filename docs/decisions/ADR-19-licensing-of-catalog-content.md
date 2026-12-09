---
id: ADR-19
title: Ship only redistributable catalog content, skeletons for copyrighted standards
status: Accepted
scope: spec
specs: [SPEC-2]
requirements: [REQ-2.9]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-19: Ship only redistributable catalog content, skeletons for copyrighted standards

## Context

Sources differ legally: EU legislation may be reused with attribution (Commission Decision
2011/833/EU; legislative texts carry no copyright); the BSI Stand-der-Technik-Bibliothek is
licensed CC BY-SA 4.0 (GitHub licence field, checked 2026-12-09); NIST publications are US
government works; ISO/IEC standards are copyrighted and sold.

## Decision

- Ship EU AI Act, BSI Grundschutz++ and NIST catalogs with source, edition and licence
  attribution in catalog metadata, UI and exports. BSI-derived catalogs keep CC BY-SA 4.0
  (share-alike applies to the catalog content, not to SpecHub's code).
- For ISO/IEC 27001 and 42001 ship only skeletons: control numbers and neutral short titles
  written by us, no normative text; customers add text from their licensed copy (stored
  only in their instance, never exported to templates).
- Each template records its licence; export refuses to include customer-added text marked as
  licensed when exporting a template.
- A legal check of the ISO skeleton approach is required before release.

## Consequences

- Template catalogs live in a separate directory with their own LICENSE notices.
