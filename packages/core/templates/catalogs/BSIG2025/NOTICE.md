# BSI-Gesetz (BSIG 2025, NIS-2-Umsetzung) – Quelle und Lizenz

- Gesetz: Gesetz über das Bundesamt für Sicherheit in der Informationstechnik und über die
  Sicherheit in der Informationstechnik von Einrichtungen (BSI-Gesetz – BSIG), erlassen als
  Artikel 1 des NIS-2-Umsetzungs- und Cybersicherheitsstärkungsgesetzes vom 2. Dezember
  2025, BGBl. 2025 I Nr. 301; in Kraft seit 6. Dezember 2025 (Art. 30 des Gesetzes, laut
  Fußnote der Quelle). Stand der
  Quelle: „Zuletzt geändert durch Art. 2 G v. 30.11.2026 I Nr. 364“.
- Quelle: konsolidierte XML-Fassung des Bundesministeriums der Justiz und für
  Verbraucherschutz auf gesetze-im-internet.de (juris), abgerufen am 2026-12-15 von
  <https://www.gesetze-im-internet.de/bsig_2025/xml.zip> (Datenstand `builddate` 20261202215526)
  - `xml.zip`: 55,051 bytes, SHA-256
    `a4ae0c3278844bd78594e514bea01ca27b972562c7fb929aece4ee9ad37454c4`
  - `BJNR12D0B0025.xml`: 273,170 bytes, SHA-256
    `7d8da2eb12be3c94e6174030e025c86767ca7ce61bbda61402236703a9b78c86`
- Build: `python3 -I scripts/build-bsig-template.py [--zip FILE]` (deterministisch; lädt das
  Archiv ohne `--zip` herunter). Teile und Kapitel sind Gruppen (`Teil.3`,
  `Teil.3.Kap.2`), die Paragraphen sind Controls (`Par.30`, Label `§ 30`) mit dem
  Gesetzestext als Statement, die Anlagen 1 und 2 sind Controls (`Anlage.1`) in der Gruppe
  `Anlagen` (Tabellen als Markdown-Tabellen). Fußnoten von juris zu einem Paragraphen
  stehen in dessen Guidance. Der Wortlaut ist unverändert; nur das Layout ist umgesetzt
  (Absätze, Nummern und Buchstaben als Markdown-Listen).
- Besonderheit: Die konsolidierte Fassung enthält zwei Paragraphen mit der Nummer 66
  („Anwendungsbestimmungen und Übergangsregelung“ und „Notifizierung und Akkreditierung“);
  der zweite hat die ID `Par.66-2` (Label `§ 66` unverändert).
- Lizenz: Gesetze sind amtliche Werke und genießen keinen urheberrechtlichen Schutz
  (§ 5 Abs. 1 UrhG). Die konsolidierte Fassung auf gesetze-im-internet.de ist nicht
  amtlich; verbindlich ist nur die im Bundesgesetzblatt verkündete Fassung
  (<https://www.recht.bund.de/>).
- Quellenangabe: Bundesministerium der Justiz und für Verbraucherschutz,
  <https://www.gesetze-im-internet.de/bsig_2025/>.
