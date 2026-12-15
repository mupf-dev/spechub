# OWASP Secure Coding Practices Quick Reference Guide – source and licence

- Document: "Secure Coding Practices – Quick Reference Guide", Open Worldwide Application
  Security Project (OWASP), editor Keith Turpin; latest stable English version (`stable-en`,
  "Stable, February 2023 onwards"), checklist chapter
  <https://owasp.org/www-project-secure-coding-practices-quick-reference-guide/stable-en/02-checklist/05-checklist>.
- Project status: the OWASP project is archived; the stable version stays on the project
  pages and the checklists were migrated to the OWASP Developer Guide. The former repository
  `OWASP/secure-coding-practices-quick-reference-guide` (releases up to v2.0.1) points to the
  project pages as the source of the document.
- Source: `stable-en/02-checklist/05-checklist.md` of
  <https://github.com/OWASP/www-project-secure-coding-practices-quick-reference-guide>
  (archived), commit `a643255efc757550aad846e6ddf2d905220795ed` (2024-05-22), retrieved
  2026-12-15, 22,426 bytes, SHA-256
  `e98358d4799454ca12c89e2d7501447499ffb5f999cf6ab3bbb3d1b9f49825d5`. Licence file of that
  commit (`license.txt`, CC BY-SA 4.0 legal code): SHA-256
  `7abe19ec9bb73b36141b999b861d24ad855e808bafe0f81e84cce28556f6c297`; the document metadata
  (`stable-en/title.yaml`) states "rights: Creative Commons Attribution-ShareAlike 4.0
  International (CC BY-SA 4.0)".
- Build: `python3 -I scripts/build-owasp-scp-template.py [--src FILE]` (deterministic;
  downloads the file when none is given). The 14 checklist sections are groups (`SCP.2.1` …
  `SCP.2.14`, numbered as in the guide's checklist index), the 218 practices are controls
  (`SCP.2.1.1`, label `2.1.1`) with the practice as statement. The guide does not number
  individual practices: the third number is the position within the section, assigned by
  SpecHub in document order (it is not the numbering of the v2.1 PDF used by OWASP
  Cornucopia). Control titles are the practice text, shortened to about 100 characters with
  "…" where longer. Wording is unchanged; wrapped lines are joined and Markdown escapes of
  quotes removed.
- Licence: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0),
  <https://creativecommons.org/licenses/by-sa/4.0/>.
- Attribution: "Secure Coding Practices – Quick Reference Guide" (Stable) by the Open
  Worldwide Application Security Project (OWASP), editor Keith Turpin,
  <https://owasp.org/www-project-secure-coding-practices-quick-reference-guide/>, licensed
  under CC BY-SA 4.0. Changes: converted to an OSCAL catalog, practice numbers and shortened
  titles added. Under the share-alike term this template and catalogs derived from it may
  only be redistributed under CC BY-SA 4.0; this applies to the catalog content, not to
  SpecHub's code (ADR-19).
