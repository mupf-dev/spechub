# NIS 2 Directive (Directive (EU) 2022/2555) – source and licence

The same notice applies to `NIS2DE` (German language version).

- Legal act: Directive (EU) 2022/2555 of the European Parliament and of the Council of
  14 December 2022 on measures for a high common level of cybersecurity across the Union,
  amending Regulation (EU) No 910/2014 and Directive (EU) 2018/1972, and repealing
  Directive (EU) 2016/1148 (NIS 2 Directive), OJ L 333, 27.12.2022, p. 80–152, ELI <http://data.europa.eu/eli/dir/2022/2555/oj>, CELEX 32022L2555, EUR-Lex
  <https://eur-lex.europa.eu/eli/dir/2022/2555/oj>.
- Source document: the Official Journal XHTML manifestation from the Publications Office
  (Cellar), retrieved 2026-12-15 from `http://publications.europa.eu/resource/celex/32022L2555`
  with the headers `Accept: application/xhtml+xml` and `Accept-Language: eng` (or `deu`)
  - English: `cellar/9b84d482-85bd-11ed-9887-01aa75ed71a1.0006.03/DOC_1`, 702,913 bytes,
    SHA-256 `6ee66d5c419d9a056fb98d94083cacf9b818803bd6b416435718e0d4919cb589`
  - German: `cellar/9b84d482-85bd-11ed-9887-01aa75ed71a1.0004.03/DOC_1`, 742,061 bytes,
    SHA-256 `48011abb43c5cc0b0aed6f7eea929a39e1f9c74134482072a5aacf28ff0ebd37`
- Build: `python3 -I scripts/build-eu-oj-templates.py --act nis2` (deterministic;
  downloads the documents, or reads them with `--src DIR`). The 9 chapters are groups (`Ch.IV`), the 46 articles are controls (`Art.21`,
  label `Article 21`) with the article text as statement, the 3 annexes are controls
  (`Annex.I`) in the group `Annexes` (their tables as Markdown tables). Recitals, footnotes,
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
