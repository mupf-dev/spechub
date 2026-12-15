# Barrierefreiheitsstärkungsgesetz (BFSG) – source and licence

- Law: Barrierefreiheitsstärkungsgesetz vom 16. Juli 2021 (BGBl. I S. 2970), Article 1 of the
  Act implementing Directive (EU) 2019/882; last amended by Article 32 of the Act of
  6 May 2024 (BGBl. 2024 I Nr. 149). In force since 28 June 2025.
- Source: the consolidated XML of gesetze-im-internet.de (Federal Ministry of Justice and
  Consumer Protection and Federal Office of Justice), <https://www.gesetze-im-internet.de/bfsg/xml.zip>,
  retrieved 2026-12-15; document build date 2025-06-27 21:55:01 (`builddate` 20250627215501)
  - `xml.zip`: 24,754 bytes, SHA-256
    `cc4d57138ed4aa6d0d85c9fdadc84fb7b5eb4556e97e8da54b80da5e5e3d1cda`
  - `BJNR297010021.xml`: 127,628 bytes, SHA-256
    `9994febb5642a91b94637c20c6386d09c2d25cdbad121190c7efa5c46d789b0b`
- Build: `python3 -I scripts/build-gii-templates.py --key BFSG [--src BFSG=FILE]`
  (deterministic; downloads the zip when no file is given). The 10 divisions are groups
  (`Abschnitt.1` … `Abschnitt.10`), the 40 sections are controls (`Par.1` … `Par.38`,
  including `Par.5a` and `Par.5b`, label `§ 5a`) with their text as statement, the 4 annexes
  are controls (`Anlage.1` … `Anlage.4`) in the group `Anlagen`. Table of contents,
  footnotes and the documentation's comments (Fundstelle, Textnachweis) are left out.
  Wording is unchanged; only the layout is converted (paragraphs, numbered items as Markdown
  lists).
- Licence: German federal law is an official work (amtliches Werk) under § 5 Abs. 1 UrhG and
  enjoys no copyright protection; it may be reproduced and distributed freely. The source
  is named as a matter of good practice.
- Note: the text from gesetze-im-internet.de is a non-official consolidated version; only the
  version promulgated in the Bundesgesetzblatt is authentic.
- The concrete accessibility requirements are in the ordinance `BFSGV` (separate template).
