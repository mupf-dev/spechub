# General Data Protection Regulation (Regulation (EU) 2016/679) – source and licence

The same notice applies to `DSGVO` (German language version).

- Legal act: Regulation (EU) 2016/679 of the European Parliament and of the Council of
  27 April 2016 on the protection of natural persons with regard to the processing of
  personal data and on the free movement of such data, and repealing Directive 95/46/EC
  (General Data Protection Regulation), OJ L 119, 4.5.2016, p. 1–88, ELI <http://data.europa.eu/eli/reg/2016/679/oj>, CELEX 32016R0679, EUR-Lex
  <https://eur-lex.europa.eu/eli/reg/2016/679/oj>.
- Source document: the Official Journal XHTML manifestation from the Publications Office
  (Cellar), retrieved 2026-12-15 from `http://publications.europa.eu/resource/celex/32016R0679`
  with the headers `Accept: application/xhtml+xml` and `Accept-Language: eng` (or `deu`)
  - English: `cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1.0006.03/DOC_1`, 806,864 bytes,
    SHA-256 `962539af03738bf552319ff4ce42d69e5f95a576307c4dfed7bf87e81b646b9d`
  - German: `cellar/3e485e15-11bd-11e6-ba9a-01aa75ed71a1.0004.03/DOC_1`, 862,613 bytes,
    SHA-256 `219040a03cea829785c9f9752dcab9bfcee7b3c012092f5da8567640a816116d`
- Build: `python3 -I scripts/build-eu-oj-templates.py --act gdpr` (deterministic;
  downloads the documents, or reads them with `--src DIR`). The 11 chapters and their 15 sections are groups (`Ch.IV`, `Ch.IV.Sec.2`),
  the 99 articles are controls (`Art.32`, label `Article 32`) with the article text as
  statement. Recitals, footnotes,
  signatures and the title page are not included. Wording is unchanged; only the layout is
  converted (paragraphs and points as Markdown lists, tables as Markdown tables, footnote
  markers inline). The text is the original publication in the Official Journal; corrigenda
  published later and amendments are not incorporated.
- Licence: EU legislation. Reuse of the document is authorised under Commission Decision
  2011/833/EU on the reuse of Commission documents, provided the source is acknowledged and
  the meaning is not distorted; legislative texts are not subject to copyright restrictions
  in this respect. EUR-Lex legal notice: <https://eur-lex.europa.eu/content/legal-notice/legal-notice.html>.
- Attribution: © European Union, <https://eur-lex.europa.eu/>. Only the European Union
  legislation published in the Official Journal of the European Union is deemed authentic.
