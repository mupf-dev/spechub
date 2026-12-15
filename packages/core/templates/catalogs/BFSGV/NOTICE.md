# Verordnung zum Barrierefreiheitsstärkungsgesetz (BFSGV) – source and licence

- Ordinance: Verordnung über die Barrierefreiheitsanforderungen für Produkte und
  Dienstleistungen nach dem Barrierefreiheitsstärkungsgesetz (BFSGV) vom 15. Juni 2022
  (BGBl. I S. 928), amended by Article 1 of the Ordinance of 10 July 2026
  (BGBl. 2026 I Nr. 205). It sets out the accessibility requirements of § 3 (2) BFSG.
- Source: the consolidated XML of gesetze-im-internet.de (Federal Ministry of Justice and
  Consumer Protection and Federal Office of Justice), <https://www.gesetze-im-internet.de/bfsgv/xml.zip>,
  retrieved 2026-12-15; document build date 2026-07-15 21:55:04 (`builddate` 20260715215504)
  - `xml.zip`: 8,641 bytes, SHA-256
    `c01d9eafd153b9ab2de1a6ac65f958c31e7a2e62f11037001169fce5840fcefa`
  - `BJNR092800022.xml`: 40,755 bytes, SHA-256
    `e43e5b396502e4d72afc5f77be4b0502253be99e1c343441a47849a2c8418aad`
- Build: `python3 -I scripts/build-gii-templates.py --key BFSGV [--src BFSGV=FILE]`
  (deterministic; downloads the zip when no file is given). The ordinance has no divisions:
  its 22 sections are catalog-level controls (`Par.1` … `Par.22`, label `§ 1`) with their
  text as statement. Promulgation formula (Eingangsformel), closing formula, table of
  contents and footnotes are left out. Wording is unchanged; only the layout is converted
  (paragraphs, numbered items as Markdown lists).
- Licence: German federal ordinances are official works (amtliche Werke) under § 5 Abs. 1
  UrhG and enjoy no copyright protection; they may be reproduced and distributed freely. The
  source is named as a matter of good practice.
- Note: the text from gesetze-im-internet.de is a non-official consolidated version; only the
  version promulgated in the Bundesgesetzblatt is authentic.
