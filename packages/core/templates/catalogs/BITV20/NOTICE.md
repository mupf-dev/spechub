# Barrierefreie-Informationstechnik-Verordnung (BITV 2.0) – source and licence

- Ordinance: Verordnung zur Schaffung barrierefreier Informationstechnik nach dem
  Behindertengleichstellungsgesetz (Barrierefreie-Informationstechnik-Verordnung – BITV 2.0)
  vom 12. September 2011 (BGBl. I S. 1843), last amended by Article 1 of the Ordinance of
  24 October 2023 (BGBl. 2023 I Nr. 286).
- Source: the consolidated XML of gesetze-im-internet.de (Federal Ministry of Justice and
  Consumer Protection and Federal Office of Justice), <https://www.gesetze-im-internet.de/bitv_2_0/xml.zip>,
  retrieved 2026-12-15; document build date 2023-11-08 21:35:02 (`builddate` 20231108213502)
  - `xml.zip`: 11,381 bytes, SHA-256
    `a6d2a0db93fdc24d2a317b51a51049fbba27e09afec8eab2e7275faaca0b6586`
  - `BJNR184300011.xml`: 27,469 bytes, SHA-256
    `bbfd350866573f10b98b291701d59343a23e507d3f89dabbdcfd9670c501ba51`
- Build: `python3 -I scripts/build-gii-templates.py --key BITV20 [--src BITV20=FILE]`
  (deterministic; downloads the zip when no file is given). The ordinance has no divisions:
  its 11 sections are catalog-level controls (`Par.1` … `Par.10`, including `Par.2a`, label
  `§ 2a`) with their text as statement; the annexes are controls in the group `Anlagen`:
  `Anlage.1` is repealed ("(weggefallen)") and withdrawn, `Anlage.2` holds the rules for
  German Sign Language and Easy Language. The graphic in Anlage 2 (symbol for German Sign
  Language) is not copied; the statement links the official image
  <https://www.gesetze-im-internet.de/normengrafiken/bgbl1_2011/j1843_0010.jpg>.
  Promulgation formula, footnotes and the documentation's comments are left out. Wording is
  unchanged; only the layout is converted (paragraphs, numbered items as Markdown lists).
- Licence: German federal ordinances are official works (amtliche Werke) under § 5 Abs. 1
  UrhG and enjoy no copyright protection; they may be reproduced and distributed freely. The
  source is named as a matter of good practice.
- Not included: § 3 refers to harmonised standards (in practice EN 301 549); their text is
  copyrighted by the standards organisations and not part of this template.
- Note: the text from gesetze-im-internet.de is a non-official consolidated version; only the
  version promulgated in the Bundesgesetzblatt is authentic.
