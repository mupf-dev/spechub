# OSCAL test fixtures – sources and licences

These files are test fixtures for `packages/core/src/oscal/` (phase 7 contract, ADR-24). The
large catalogs are stored gzip-compressed (`gzip -9 -n`); the SHA-256 values below are those
of the original, uncompressed files as downloaded. They are not shipped as catalog templates
(templates live in `templates/catalogs/`, ADR-19).

## nist-sp800-53-rev5-catalog.json.gz

- Source: <https://github.com/usnistgov/oscal-content>, file
  `nist.gov/SP800-53/rev5/json/NIST_SP-800-53_rev5_catalog.json`
- Commit: `f0de6d8d8c059d374f15e0ae07508d82e370fc1d` (2026-10-22)
- Content: NIST SP 800-53 Rev. 5, catalog version 5.2.0, `oscal-version` 1.2.3
- Size: 10,448,237 bytes uncompressed
- SHA-256 (uncompressed): `64ca6b4161de51ab6af098a7d101d326f14c95e1abf721396cd8a049e8115eeb`
- Licence: work of the United States government (NIST), not subject to copyright protection
  in the United States (17 U.S.C. § 105); additionally dedicated to the public domain
  worldwide under CC0 1.0 Universal (see `LICENSE.md` of the repository).

## bsi-grundschutzpp-resolved-catalog.json.gz

- Source: <https://github.com/BSI-Bund/Stand-der-Technik-Bibliothek>, file
  `control_layer/Grundschutz++/Grundschutz++-resolved_catalog.json`
- Commit: `685defc38c3ecbe5534bee922244c4b105c7d218` (2026-12-08)
- Content: „Anwenderkatalog Grundschutz++“, version `2026-12-04T02:58:12.236022+00:00`,
  `oscal-version` 1.1.3
- Size: 5,405,371 bytes uncompressed
- SHA-256 (uncompressed): `23a6151516247f91de77dcf679994f75f5ed892d9f378c042d5fe412193d7e95`
- Licence: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0),
  <https://creativecommons.org/licenses/by-sa/4.0/>
- Attribution: „Anwenderkatalog Grundschutz++“ by the Bundesamt für Sicherheit in der
  Informationstechnik (BSI), Stand-der-Technik-Bibliothek, licensed under CC BY-SA 4.0. The
  file is unmodified apart from gzip compression; under the share-alike term it may only be
  redistributed under CC BY-SA 4.0 (this applies to the fixture, not to SpecHub's code).

## oscal_catalog_schema.json, oscal_component_schema.json

- Source: release assets of OSCAL v1.2.3,
  <https://github.com/usnistgov/OSCAL/releases/tag/v1.2.3>
- Sizes: 55,199 bytes (catalog), 82,323 bytes (component definition), stored uncompressed
- SHA-256 (catalog): `ab95836e9e8dfeb6fde80007f6cc76fa3192f595d427c751a3f3923c3f474fc2`
- SHA-256 (component): `95e76881151ececd5cb1a93ff0f70ad74b8cc1aa58771626ac8b262bf2c8e001`
- Licence: work of the United States government (NIST), public domain in the United States;
  additionally CC0 1.0 Universal worldwide (see `LICENSE.md` of the repository).

## small-catalog.json

Hand-written for SpecHub's tests (nested groups, nested controls, a withdrawn control, params
with insertions, unknown fields at every level). Same licence as SpecHub.
