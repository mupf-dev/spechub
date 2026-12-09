---
id: ADR-18
title: OSCAL as exchange format for catalogs and applicability
status: Accepted
scope: spec
specs: [SPEC-2]
requirements: [REQ-2.7, REQ-2.8]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-18: OSCAL as exchange format for catalogs and applicability

## Context

Catalogs must be importable and kept current. NIST publishes SP 800-53 in OSCAL; the BSI
publishes its Stand-der-Technik-Bibliothek (Grundschutz++) in OSCAL JSON/XML on GitHub
(`BSI-Bund/Stand-der-Technik-Bibliothek`, checked 2026-12-09).

## Options

### Own JSON/Markdown format only

**Pros**

- Full control, consistent with ADR-1.

**Cons**

- Every source needs a custom converter; no interoperability with GRC tools.

### OSCAL catalog model for import/export (chosen)

**Pros**

- Directly consumes NIST and BSI sources; GRC tools can read the export.

**Cons**

- OSCAL is large; only the catalog subset (groups, controls, parts, props) is supported at
  first.

## Decision

Import and export OSCAL catalog JSON (subset: metadata, groups, controls incl. nested
controls, statement parts, props, links). Applicability decisions are exported in a form
compatible with OSCAL component definitions / SSP implemented requirements where possible.
Markdown export of catalogs (ADR-1 style) is offered for review in Git.

## Consequences

- The OSCAL version supported is pinned and tested with the real NIST and BSI files.
- Future of the OSCAL foundation does not affect the published formats already in use.
