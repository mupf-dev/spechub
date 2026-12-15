# EU AI Act (Regulation (EU) 2024/1689) – source and licence

The same notice applies to `EUAIACTDE` (German language version).

- Legal act: Regulation (EU) 2024/1689 of the European Parliament and of the Council of
  13 June 2024 laying down harmonised rules on artificial intelligence (Artificial
  Intelligence Act), OJ L, 2024/1689, 12.7.2024, ELI <http://data.europa.eu/eli/reg/2024/1689/oj>,
  CELEX 32024R1689, EUR-Lex <https://eur-lex.europa.eu/eli/reg/2024/1689/oj>.
- Source document: the Official Journal XHTML manifestation from the Publications Office
  (Cellar), retrieved 2026-12-15 from `http://publications.europa.eu/resource/celex/32024R1689`
  with the headers `Accept: application/xhtml+xml` and `Accept-Language: eng` (or `deu`)
  - English: `cellar/dc8116a1-3fe6-11ef-865a-01aa75ed71a1.0006.03/DOC_1`, 1,262,391 bytes,
    SHA-256 `8f0b656302f9864cc87e040c371f209a9d65ae1a6cecc25ca5eb737e872d721a`
  - German: `cellar/dc8116a1-3fe6-11ef-865a-01aa75ed71a1.0004.03/DOC_1`, 1,338,179 bytes,
    SHA-256 `126daa7d62d9b0e9f4700d9ba5504b4a59ca9205b8764a1a27e40817d3144b3b`
- Build: `python3 -I scripts/build-eu-ai-act-template.py [--en FILE] [--de FILE]`
  (deterministic; downloads the documents when no files are given). Chapters and sections
  are groups (`Ch.III`, `Ch.III.Sec.2`), the 113 articles are controls (`Art.13`) with the
  article text as statement, the 13 annexes are controls (`Annex.III`) in the group
  `Annexes`. Recitals, signatures and the title page are not included. Wording is unchanged;
  only the layout is converted (paragraphs and points as Markdown lists, footnote markers
  inline).
- Licence: EU legislation. Reuse of the document is authorised under Commission Decision
  2011/833/EU on the reuse of Commission documents, provided the source is acknowledged and
  the meaning is not distorted; legislative texts are not subject to copyright restrictions
  in this respect. EUR-Lex legal notice: <https://eur-lex.europa.eu/content/legal-notice/legal-notice.html>.
- Attribution: © European Union, <https://eur-lex.europa.eu/>. Only the European Union
  legislation published in the Official Journal of the European Union is deemed authentic.
