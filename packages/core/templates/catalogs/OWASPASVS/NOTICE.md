# OWASP ASVS 5.0.0 – source and licence

- Source: OWASP Application Security Verification Standard 5.0.0, release
  `v5.0.0_release` of <https://github.com/OWASP/ASVS> (tag commit
  `5cf9b032440be53ce345ab3c130fda46ba1ce7a2`, released 2025-05-30), release asset
  `OWASP_Application_Security_Verification_Standard_5.0.0_en.json`, retrieved 2026-12-15 from
  <https://github.com/OWASP/ASVS/releases/download/v5.0.0_release/OWASP_Application_Security_Verification_Standard_5.0.0_en.json>, 149,407 bytes, SHA-256
  `bcdbec214d70abcfad9284a31d4f9e5134305831d628aad3aa85d7e26626cb35`
- Build: `python3 -I scripts/build-owasp-templates.py --only OWASPASVS` (deterministic;
  downloads the asset, or reads it from `--src DIR`). Chapters (`V1`) and sections (`V1.1`)
  are groups, the 345 requirements are controls (`V1.1.1`) with the requirement as
  statement and the level as prop `level`. The text is unchanged; chapter introductions and
  appendices of the standard are not included.
- Licence: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0),
  <https://creativecommons.org/licenses/by-sa/4.0/>.
- Attribution: OWASP Application Security Verification Standard 5.0.0 by the OWASP
  Foundation, <https://owasp.org/www-project-application-security-verification-standard/>,
  licensed under CC BY-SA 4.0. Changes: converted to OSCAL (structure only). Under the
  share-alike term this template and catalogs derived from it may only be redistributed
  under CC BY-SA 4.0; this applies to the catalog content, not to SpecHub's code (ADR-19).
