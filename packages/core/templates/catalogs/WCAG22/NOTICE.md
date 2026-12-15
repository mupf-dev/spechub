# WCAG 2.2 – source and licence

- Document: Web Content Accessibility Guidelines (WCAG) 2.2, W3C Recommendation
  12 December 2024. This version: <https://www.w3.org/TR/2024/REC-WCAG22-20241212/>, latest
  version: <https://www.w3.org/TR/WCAG22/>.
- Status: W3C Recommendation.
- Source document: the HTML of the dated version, retrieved 2026-12-15 (byte-identical to
  the latest-version URL on that day), 512,457 bytes, SHA-256
  `6e3c5fe397257cae509a2fb4752b73062cf8cbeb92c2cec618989b17e4cf7057`.
- Build: `python3 -I scripts/build-wcag22-template.py [--src FILE]` (deterministic; downloads
  the document when no file is given). The 4 principles are groups (`Principle.1`), the 13
  guidelines nested groups (`Guideline.1.1`), each with its normative sentence as `overview`
  part; the 87 success criteria are controls (`SC.1.1.1`, label `1.1.1`) with the criterion
  text as statement and the prop `conformance-level` (`A`: 31, `AA`: 24, `AAA`: 31) in
  `urn:spechub:oscal`. 4.1.1 Parsing ("Obsolete and removed" in WCAG 2.2) is a withdrawn
  control without text. Only normative text is included (WCAG 2.2, section 5.1: notes,
  examples, introductory material and appendices are informative); links to the
  "Understanding" documents, "New" markers and the glossary are left out. Wording is
  unchanged; only the layout is converted (definition lists as bold terms, lists as
  Markdown lists, links reduced to their text).
- Licence: W3C Document License (2023 version), in effect since 1 January 2023,
  <https://www.w3.org/copyright/document-license-2023/> (the document links
  <https://www.w3.org/copyright/document-license/> as its "document use" rules). It permits
  copying and distributing the document or portions of it in any medium for any purpose
  without fee, provided every copy includes (1) a link or URL to the original W3C document,
  (2) the pre-existing copyright notice and (3) the status of the document; derivative works
  and portions may be prepared and distributed "in software, in supporting materials
  accompanying software, and in documentation of software" if they include the notice
  below; publishing derivative works for use as a technical specification is prohibited.
  The name and trademarks of W3C may not be used in advertising or publicity without
  permission.
- Copyright notice of the original: Copyright © 2020-2024 World Wide Web Consortium. W3C®
  liability, trademark and document use rules apply.
- Notice (W3C Document License): "Copyright © 2023 W3C®. This software or document includes
  material copied from or derived from Web Content Accessibility Guidelines (WCAG) 2.2,
  <https://www.w3.org/TR/WCAG22/>."
- Disclaimer (from the licence): THIS DOCUMENT IS PROVIDED "AS IS," AND COPYRIGHT HOLDERS MAKE
  NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED, INCLUDING, BUT NOT LIMITED TO,
  WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT, OR TITLE;
  THAT THE CONTENTS OF THE DOCUMENT ARE SUITABLE FOR ANY PURPOSE; NOR THAT THE IMPLEMENTATION
  OF SUCH CONTENTS WILL NOT INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER
  RIGHTS. COPYRIGHT HOLDERS WILL NOT BE LIABLE FOR ANY DIRECT, INDIRECT, SPECIAL OR
  CONSEQUENTIAL DAMAGES ARISING OUT OF ANY USE OF THE DOCUMENT OR THE PERFORMANCE OR
  IMPLEMENTATION OF THE CONTENTS THEREOF.
- Licence page retrieved 2026-12-15 from <https://www.w3.org/copyright/document-license/>,
  SHA-256 `4737e4d64d660e9cb653c0e8620f6ce3874a873f209f440323b1d1e9ccb14071`.
- The catalog and the template are not covered by SpecHub's licence (ADR-19). Catalogs
  edited in SpecHub are derivative works in software under the clause above and keep this
  notice through the catalog source (shown in the API and in every export).
