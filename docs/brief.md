# Original brief (German, verbatim)

> Source of SPEC-1. The UI language of the product is German; this brief is kept in its
> original language. Received 2026-12-09.

# Umsetzungsprompt: Web-App für Spec-Driven Development

## Auftrag

Baue eine selbst gehostete Webapplikation (Arbeitstitel: **SpecHub**), mit der Entwicklerteams spec-driven arbeiten. Das Tool ist die verbindliche Quelle für Specs, Architektur- und Umsetzungsentscheidungen, Umsetzungspläne und Tasks. Es stellt diese Inhalte gleichwertig für Menschen (Web-UI) und für KI-Agenten (MCP-Server und REST-API) bereit.

Das Problem, das gelöst wird: In agentischer Entwicklung liegen Anforderungen und Entscheidungen heute verstreut in Chats, Tickets und Köpfen. Agenten arbeiten dadurch mit veraltetem oder unvollständigem Kontext, und niemand kann später nachvollziehen, warum etwas so gebaut wurde. SpecHub soll sicherstellen, dass ein Agent immer genau den freigegebenen Stand einer Spec samt der dazugehörigen Entscheidungen erhält, und dass jede Änderung einem Menschen oder Agenten zugeordnet werden kann.

Die Nutzer arbeiten häufig für regulierte Kunden (KRITIS, Finanzsektor). Nachvollziehbarkeit, Freigaben durch Menschen und ein lückenloses Änderungsprotokoll sind deshalb Kernanforderungen und kein Beiwerk.

## Leitprinzipien

1. **Freigegeben heißt unveränderlich.** Eine freigegebene Spec-Revision wird nie mehr editiert. Änderungen erzeugen eine neue Revision, die erneut durch das Review läuft.
2. **Agenten schlagen vor, Menschen geben frei.** Agenten dürfen lesen, Tasks bearbeiten, Entscheidungen und Spec-Änderungen vorschlagen und Fragen stellen. Freigaben (Spec-Approval, Annahme einer Entscheidung) kann ausschließlich ein Mensch erteilen. Das wird serverseitig erzwungen, nicht nur in der UI.
3. **Alles ist rückverfolgbar.** Anforderung → Akzeptanzkriterium → Task → Nachweis (PR, Commit, Testergebnis), und Entscheidung ↔ betroffene Anforderungen. Jede Kette muss in beide Richtungen navigierbar sein.
4. **Markdown ist das Inhaltsformat.** Alle Freitexte sind Markdown. Jede Spec und jede Entscheidung lässt sich verlustfrei als Markdown-Datei mit YAML-Frontmatter exportieren und wieder importieren. Das hält den Weg zu einem späteren Git-Sync offen.
5. **Eine Fachlogik, drei Zugänge.** Web-UI, REST-API und MCP-Server nutzen dieselbe Service-Schicht mit denselben Berechtigungs- und Validierungsregeln. Es gibt keine Logik, die nur in einem der Zugänge existiert.

## Fachliches Modell

**Struktur:** Workspace (Team/Organisation) → Projekt → Specs, Entscheidungen, Pläne.

**Spec**
- Stabile ID pro Projekt (z. B. `SPEC-12`), Titel, Owner, Tags.
- Inhalt in festen Abschnitten: Kontext und Problem, Ziele, Nicht-Ziele, Anforderungen, Akzeptanzkriterien, Randbedingungen (technisch, regulatorisch), offene Fragen.
- Anforderungen sind einzelne Objekte mit stabiler ID (`REQ-12.3`), Priorität (Must/Should/Could) und Text.
- Akzeptanzkriterien sind einzelne Objekte (`AC-12.3.1`), hängen an genau einer Anforderung und sind prüfbar formuliert (Given/When/Then empfohlen, nicht erzwungen).
- Revisionen: jede Spec hat nummerierte Revisionen. Status je Revision: `Draft` → `In Review` → `Approved` → `Superseded`; zusätzlich `Rejected` und auf Spec-Ebene `Archived`.
- Diff-Ansicht zwischen zwei Revisionen, auf Ebene der Abschnitte und der einzelnen Anforderungen/Kriterien.

**Entscheidung (ADR)**
- Fortlaufende Nummer pro Projekt (`ADR-7`), Titel, Status: `Proposed` → `Accepted` | `Rejected`, später `Superseded` (mit Verweis auf die ablösende Entscheidung).
- Felder: Kontext, betrachtete Optionen mit Vor- und Nachteilen, Entscheidung, Konsequenzen, Entscheider, Datum.
- Verknüpfung zu Specs und einzelnen Anforderungen. Geltungsbereich: projektweit oder spec-bezogen.
- Herkunft wird festgehalten: von Mensch oder Agent vorgeschlagen, bei Agenten zusätzlich die Task, in der die Entscheidung entstand.

**Plan und Tasks**
- Ein Plan gehört zu genau einer freigegebenen Spec-Revision und enthält einen kurzen Umsetzungsansatz plus Tasks.
- Task: Titel, Beschreibung, verknüpfte Anforderungen und Akzeptanzkriterien, Abhängigkeiten zu anderen Tasks, Status (`Todo`, `In Progress`, `Blocked`, `In Review`, `Done`), Bearbeiter (Mensch oder Agent), Nachweise (URL plus Typ: PR, Commit, Testlauf, Sonstiges), Notizen des Bearbeiters.
- Wird eine neue Spec-Revision freigegeben, markiert das System den Plan und alle Tasks, deren verknüpfte Anforderungen sich geändert haben, als **veraltet** und zeigt an, was sich geändert hat.
- Abdeckungsansicht: welche Anforderungen und Akzeptanzkriterien sind noch von keiner Task abgedeckt, welche sind erledigt und belegt.

**Review und Freigabe**
- Review-Anfrage auf eine Spec-Revision mit benannten Reviewern.
- Kommentare sind an einem Abschnitt, einer Anforderung oder einem Akzeptanzkriterium verankert, können beantwortet und als erledigt markiert werden.
- Pro Projekt konfigurierbar: Anzahl nötiger Freigaben und ob der Autor selbst freigeben darf (Standard: eine Freigabe, nicht durch den Autor).
- Freigabe ist nur möglich, wenn keine offenen Kommentare und keine offenen Fragen mit Kennzeichnung „blockierend“ bestehen.

**Offene Fragen**
- Menschen und Agenten können Fragen zu einer Spec oder Task stellen. Eine Frage hat Status offen/beantwortet, optional „blockierend“, und die Antwort wird dauerhaft an der Spec gespeichert. Aus einer Antwort lässt sich mit einem Klick ein ADR-Entwurf oder ein Spec-Änderungsvorschlag erzeugen.

**Akteure und Rechte**
- Menschen melden sich per OIDC an. Rollen je Projekt: Admin, Maintainer (darf freigeben), Contributor, Reader.
- Agenten sind eigene Identitäten mit API-Token, je Projekt mit einem von zwei Scopes: `read` oder `propose` (zusätzlich Vorschläge, Fragen, Task-Bearbeitung). Einen Scope mit Freigaberechten gibt es für Agenten nicht.
- Token werden nur gehasht gespeichert, haben ein Ablaufdatum und sind einzeln widerrufbar.

**Änderungsprotokoll**
- Unveränderliches Audit-Log über alle schreibenden Vorgänge: wer (Mensch oder Agent, bei Agenten welches Token), was, wann, vorher/nachher. In der UI je Objekt einsehbar und projektweit filter- und exportierbar (CSV/JSON).

## Zugang für KI-Agenten

**REST-API**
- Versioniert unter `/api/v1`, deckt den gesamten Funktionsumfang der UI ab.
- OpenAPI-Beschreibung wird aus dem Code erzeugt und unter einer festen URL ausgeliefert.
- Einheitliches Fehlerformat, Paginierung, optimistische Sperre (ETag/Versionsfeld) bei schreibenden Zugriffen.

**MCP-Server**
- Remote erreichbar über Streamable HTTP, Authentifizierung mit demselben Agenten-Token wie die REST-API.
- Werkzeuge sind auf Agenten-Arbeitsabläufe zugeschnitten und nicht 1:1 die REST-Endpunkte. Mindestumfang:
  - `list_projects`, `search` (Volltext über Specs, Entscheidungen, Tasks)
  - `get_spec` (liefert standardmäßig die zuletzt freigegebene Revision; Entwürfe nur auf ausdrücklichen Parameter und klar als nicht freigegeben gekennzeichnet)
  - `list_decisions`, `get_decision`
  - `get_context_bundle` (siehe unten)
  - `list_tasks`, `claim_task`, `update_task`, `add_task_evidence`
  - `propose_decision` (legt ADR im Status `Proposed` an)
  - `propose_spec_change` (legt einen Änderungsvorschlag bzw. eine Draft-Revision an, verändert nie eine freigegebene Revision)
  - `ask_question`, `list_open_questions`
- Jede Werkzeugbeschreibung erklärt, wann das Werkzeug zu verwenden ist und was es nicht tut. Fehlermeldungen sagen dem Agenten, was er stattdessen tun kann (z. B. „Freigabe erfordert einen Menschen; stelle stattdessen eine Review-Anfrage“).

**Kontextpaket (`get_context_bundle`)**
Das wichtigste Werkzeug. Liefert für eine Task oder eine Spec ein einziges Markdown-Dokument, das ein Agent ohne weitere Abfragen als Arbeitsgrundlage nutzen kann:
- Task mit verknüpften Anforderungen und Akzeptanzkriterien im Wortlaut
- relevante Abschnitte der freigegebenen Spec-Revision (Kontext, Nicht-Ziele, Randbedingungen)
- alle angenommenen Entscheidungen mit Bezug zu diesen Anforderungen sowie projektweite Entscheidungen
- beantwortete Fragen mit Bezug
- Kopfzeile mit Spec-ID, Revision, Freigabedatum und einem Hinweis, falls die Task als veraltet markiert ist

Dasselbe Paket ist in der UI als „Kontext für Agenten kopieren“ und über die REST-API abrufbar.

## Integrationen

In dieser Version gibt es **keine** Anbindung an Fremdsysteme. Azure DevOps, GitHub und Jira folgen später. Bereite das so vor, dass sie ohne Umbau ergänzt werden können:
- Externe Verweise als eigenes Konzept an Specs und Tasks (System, Typ, URL, externe ID).
- Ausgehende Webhooks für Domänenereignisse (Spec freigegeben, Entscheidung angenommen, Task-Status geändert), signiert und pro Projekt konfigurierbar.
- Eine klar abgegrenzte Adapter-Schnittstelle im Code, dokumentiert in einem ADR. Keine halbfertigen Adapter implementieren.

## Technische Vorgaben

Folgende Vorgaben sind Standard. Weiche nur mit Begründung in einem ADR ab.

- TypeScript durchgängig, ein Repository.
- Web-UI und REST-API als eine Anwendung, MCP-Server als eigener Einstiegspunkt auf derselben Service-Schicht.
- PostgreSQL als einzige Datenhaltung, Schemaänderungen ausschließlich über versionierte Migrationen. Volltextsuche mit Postgres-Bordmitteln.
- MCP über das offizielle TypeScript-SDK.
- Anmeldung über generisches OIDC (Zielumgebung: Microsoft Entra ID). Für lokale Entwicklung ein per Umgebungsvariable aktivierbarer Dev-Login, der in Produktionskonfiguration nicht aktivierbar ist.
- Betrieb als Container: `docker compose up` startet App, MCP-Server und Datenbank lauffähig mit Beispieldaten. Konfiguration nur über Umgebungsvariablen, keine Secrets im Repository.
- Health- und Readiness-Endpunkte, strukturierte Logs (JSON), keine Inhalte von Specs oder Token in Logs.
- UI-Sprache Deutsch, vorbereitet für weitere Sprachen. Code, Kommentare, Commits und technische Dokumentation auf Englisch.
- UI: sachlich, dicht, tastaturbedienbar, heller und dunkler Modus. Markdown-Editor mit Vorschau.

Prüfe aktuelle Versionen und APIs der gewählten Bibliotheken in deren Dokumentation, statt dich auf Erinnerung zu verlassen. Das gilt besonders für das MCP-SDK und dessen Transport- und Authentifizierungsvorgaben.

## Arbeitsweise

Arbeite selbst spec-driven; das Repository ist der erste Anwendungsfall des Tools.

1. **Spec zuerst.** Lege unter `docs/specs/` eine Spec für SpecHub in genau dem Format an, das das Tool später exportiert (Frontmatter, Anforderungen und Akzeptanzkriterien mit IDs). Leite sie aus diesem Prompt ab.
2. **Entscheidungen festhalten.** Jede Architektur- oder Technologieentscheidung, die dieser Prompt offen lässt, kommt als ADR nach `docs/decisions/`. Das gilt auch für Annahmen: Triff bei Unklarheiten die naheliegendste Annahme, dokumentiere sie als ADR mit Status `Proposed` und arbeite weiter. Halte nur an, wenn eine Entscheidung nicht umkehrbar ist.
3. **Plan.** Lege `docs/plan.md` mit Tasks an, die jeweils auf Anforderungs-IDs verweisen. Halte den Plan während der Arbeit aktuell.
4. **In Phasen liefern,** jede Phase lauffähig und getestet, bevor die nächste beginnt:
   - Phase 1: Grundgerüst, Datenmodell, Anmeldung, Projekte, Specs mit Revisionen, Markdown-Export/-Import
   - Phase 2: Entscheidungen, Verknüpfungen, Rückverfolgbarkeit, Suche
   - Phase 3: Review und Freigabe, offene Fragen, Audit-Log
   - Phase 4: Pläne, Tasks, Veraltet-Markierung, Abdeckungsansicht
   - Phase 5: Agenten-Identitäten, REST-API vollständig mit OpenAPI, MCP-Server, Kontextpaket
   - Phase 6: Webhooks, Betriebsdokumentation, Beispieldaten, Härtung
5. **Am Ende** importierst du `docs/specs/` und `docs/decisions/` als Beispieldaten in das Tool. Wenn der Import nicht verlustfrei gelingt, ist das ein Fehler im Tool.

## Tests und Abnahme

- Unit-Tests für die Service-Schicht, insbesondere Statusübergänge und Berechtigungen.
- Integrationstests für REST-API und MCP-Werkzeuge gegen eine echte Datenbank.
- Ein End-to-End-Test für den Kernablauf.
- Tests dürfen nicht abgeschwächt oder entfernt werden, um sie grün zu bekommen. Schlägt ein Test fehl, wird die Ursache behoben.

Die Arbeit ist abgenommen, wenn dieser Ablauf auf einer frischen Installation per `docker compose up` durchläuft:

1. Ein Mensch legt ein Projekt und eine Spec mit drei Anforderungen und Akzeptanzkriterien an und stellt sie ins Review.
2. Ein zweiter Mensch kommentiert, der Kommentar wird erledigt, die Spec wird freigegeben. Der Autor selbst kann nicht freigeben.
3. Ein Plan mit Tasks wird angelegt; die Abdeckungsansicht zeigt eine nicht abgedeckte Anforderung.
4. Ein Agent verbindet sich per MCP mit einem `propose`-Token, holt das Kontextpaket zu einer Task, übernimmt sie, schlägt eine Entscheidung vor, stellt eine Frage, hängt einen Nachweis an und setzt die Task auf `In Review`.
5. Der Versuch des Agenten, die Spec freizugeben oder die Entscheidung anzunehmen, wird per MCP und per REST abgelehnt, mit einer Meldung, die den richtigen Weg nennt.
6. Ein Mensch nimmt die Entscheidung an. Sie erscheint danach im Kontextpaket.
7. Eine neue Spec-Revision ändert eine Anforderung und wird freigegeben. Die betroffene Task ist als veraltet markiert, die Diff-Ansicht zeigt die Änderung, `get_spec` liefert die neue Revision.
8. Das Audit-Log zeigt alle Schritte mit korrekter Zuordnung zu Mensch oder Agent.
9. Export der Spec und der Entscheidung als Markdown, Import in ein leeres Projekt, Ergebnis inhaltsgleich.

## Abschlussbericht

Liefere am Ende einen kurzen Bericht: was umgesetzt ist, welche Punkte des Abnahmeablaufs du tatsächlich ausgeführt hast und mit welchem Ergebnis, welche Annahmen als `Proposed`-ADR auf eine Entscheidung warten, und was bewusst offen geblieben ist. Nenne nicht verifizierte Punkte ausdrücklich als solche.
