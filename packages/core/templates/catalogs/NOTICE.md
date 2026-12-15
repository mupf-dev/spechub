# Catalog templates – sources and licences (REQ-2.9, ADR-19, SpecHub ADR-29)

Each directory holds one importable catalog template: `catalog.json.gz` (OSCAL catalog JSON,
`gzip -9 -n`), `template.json` (key, title, description, language, source with publisher,
URL, edition, licence and attribution; the source becomes the catalog's `source` on
installation and is shown in the API and in every export) and `NOTICE.md`. The template
content is not covered by SpecHub's licence (FSL-1.1-ALv2) but by the licence named in each
`NOTICE.md`. Installing a template never happens automatically (no seeding on existing
instances); a compliance manager installs it (`POST /api/v1/catalogs/templates/{key}/install`)
and gets a draft revision 1 to review and approve.

| Template     | Content                                                   | Licence                                     |
| ------------ | --------------------------------------------------------- | ------------------------------------------- |
| `NIST80053`  | NIST SP 800-53 Rev. 5.2.0 (OSCAL, usnistgov)              | Public domain (US Government work), CC0 1.0 |
| `NISTCSF2`   | NIST Cybersecurity Framework 2.0 (CPRT)                   | Public domain (US Government work)          |
| `NISTSSDF`   | NIST SP 800-218 SSDF 1.1 (CPRT)                           | Public domain (US Government work)          |
| `NISTAIRMF`  | NIST AI RMF 1.0 (AI 100-1) with Playbook (CPRT)           | Public domain (US Government work)          |
| `BSIGSPP`    | BSI Anwenderkatalog Grundschutz++                         | CC BY-SA 4.0                                |
| `BSIG2025`   | BSI-Gesetz after NIS-2 implementation (German)            | Official work, § 5 (1) UrhG                 |
| `EUAIACT`    | Regulation (EU) 2024/1689 (AI Act), English               | EU legislation, Decision 2011/833/EU        |
| `EUAIACTDE`  | Verordnung (EU) 2024/1689 (KI-Verordnung), German         | EU legislation, Decision 2011/833/EU        |
| `GDPR`       | Regulation (EU) 2016/679 (GDPR), English                  | EU legislation, Decision 2011/833/EU        |
| `DSGVO`      | Verordnung (EU) 2016/679 (DSGVO), German                  | EU legislation, Decision 2011/833/EU        |
| `NIS2`       | Directive (EU) 2022/2555 (NIS 2), English                 | EU legislation, Decision 2011/833/EU        |
| `NIS2DE`     | Richtlinie (EU) 2022/2555 (NIS-2), German                 | EU legislation, Decision 2011/833/EU        |
| `CRA`        | Regulation (EU) 2024/2847 (Cyber Resilience Act), English | EU legislation, Decision 2011/833/EU        |
| `CRADE`      | Verordnung (EU) 2024/2847 (Cyberresilienz-VO), German     | EU legislation, Decision 2011/833/EU        |
| `OWASPASVS`  | OWASP Application Security Verification Standard 5.0.0    | CC BY-SA 4.0                                |
| `OWASPLLM10` | OWASP Top 10 for LLM Applications 2025                    | CC BY-SA 4.0                                |
| `WCAG22`     | WCAG 2.2, W3C Recommendation 12 Dec 2024                  | W3C Document License (2023)                 |
| `BFSG`       | Barrierefreiheitsstärkungsgesetz                          | Amtliches Werk, § 5 Abs. 1 UrhG             |
| `BFSGV`      | Verordnung zum BFSG                                       | Amtliches Werk, § 5 Abs. 1 UrhG             |
| `BITV20`     | Barrierefreie-Informationstechnik-Verordnung              | Amtliches Werk, § 5 Abs. 1 UrhG             |
| `OWASPSCP`   | OWASP Secure Coding Practices (stable-en)                 | CC BY-SA 4.0                                |

Build scripts (deterministic, Python standard library, run with `python3 -I`):
`scripts/build-eu-ai-act-template.py` (EUAIACT, EUAIACTDE), `scripts/build-eu-oj-templates.py`
(GDPR, DSGVO, NIS2, NIS2DE, CRA, CRADE), `scripts/build-bsig-template.py` (BSIG2025),
`scripts/build-nist-cprt-templates.py` (NISTCSF2, NISTSSDF, NISTAIRMF) and
`scripts/build-owasp-templates.py` (OWASPASVS, OWASPLLM10).

No ISO/IEC content is shipped: the ISO 27001/42001 skeletons stay blocked until the legal
check required by ADR-19.
