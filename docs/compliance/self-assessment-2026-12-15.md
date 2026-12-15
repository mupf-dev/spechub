# SpecHub – Compliance-Selbstprüfung (ADR-33)

Stand: 2026-12-15 · Agent S · Projekt SPECHUB auf spechub-mcp.miefda.org
Grundlage: Code `/root/src/spechub` (nur gelesen), SPEC-1 (zuletzt freigegeben: Revision 5, REQ-1.1–1.32),
ADR-1..25 (Repo) und ADR-33 (SpecHub-Instanz), `docs/operations.md`, `docs/final-report.md`.

Alle Ergebnisse sind **offene Vorschläge** (`propose_mapping`); angenommen ist nichts. Abweichungen
haben als Verantwortlichen miefda@miefda.de und als Frist den 2027-03-15 und brauchen nach der
Annahme noch eine menschliche Freigabe.

Hinweis: Laut Auftrag ist Revision 4 die zuletzt freigegebene. Seit 09:55 ist aber Revision 5
freigegeben, und darin sind REQ-1.31 und REQ-1.32 enthalten. Die Zuordnungen nutzen nur
REQ-1.1–1.30; die Server-Antworten haben alle Zuordnungen angenommen.

## 1. Zusammenfassung je Katalog

Eingereicht: 444 Vorschläge, alle vom Server angenommen. Jeder Control hat genau einen offenen Vorschlag.

| Katalog   | Controls | anwendbar | nicht anwendbar        | Abweichung |
| --------- | -------- | --------- | ---------------------- | ---------- |
| OWASPASVS | 345      | 139       | 167 (davon 92 Stufe 3) | 39         |
| DSGVO     | 99       | 5         | 90                     | 4          |
| **Summe** | **444**  | **144**   | **257**                | **43**     |

Die 39 ASVS-Abweichungen verteilen sich auf 16 Lückenthemen (Tabelle in Abschnitt 2).

### OWASP ASVS 5.0 (Stufe 1/2)

- Die 92 Controls der Stufe 3 sind pauschal als „nicht anwendbar“ vorgeschlagen, mit der
  Begründung „Stufe 3 nicht angestrebt“ und Verweis auf ADR-33.
- Stark abgedeckt sind:
  - Injection-Schutz: Kysely parametrisiert, markdown-it mit `html:false` und Link-Allowlist.
  - CSRF: Header `X-Requested-With`, `SameSite=Lax`.
  - CSP, HSTS, nosniff, Referrer-Policy.
  - Sitzungen: 256-Bit-Referenztoken, nur als Hash gespeichert, Leerlauf- und absolute Laufzeit.
  - OIDC: PKCE, state und nonce über openid-client.
  - SSRF-Schutz für Webhooks und Update-Quellen mit DNS-Rebinding-Schutz.
  - Unveränderliches, hash-verkettetes Audit-Log.
  - Log-Redaction, Mass-Assignment-Schutz (`strictObject`), Container ohne root.
- Nicht anwendbar sind unter anderem GraphQL, WebSocket, WebRTC, SAML, LDAP und XML, die Rolle
  als OAuth-AS/RS/OP, MFA-Verfahren (solange es kein MFA gibt) sowie TLS-Terminierung und
  SIEM-Weiterleitung (Aufgabe des Betreibers).
- Echte Lücken stehen in Abschnitt 2.

### DSGVO (99 Artikel)

- Produktbezogen relevant sind Art. 5, 13, 15, 16, 17, 18, 20, 25 und 32.
- Die übrigen Artikel betreffen Pflichten des Verantwortlichen, Aufsichtsbehörden, Verfahren
  oder Schlussbestimmungen. Sie sind als nicht anwendbar vorgeschlagen, jeweils mit Begründung.
- Anwendbar (5): Art. 15 (Audit-Export nach Akteur), Art. 18 (Deaktivieren), Art. 20
  (Markdown-/CSV-/JSON-Export), Art. 25 und Art. 32.
- Abweichungen (4): Art. 5 (Speicherbegrenzung), Art. 13 (kein Link zu Datenschutzhinweisen),
  Art. 16 (Berichtigung lokaler Konten), Art. 17 (Löschung/Anonymisierung).

### CRA Anhang I (CRADE) und WCAG 2.2 (WCAG22)

**Noch nicht bewertet.** Bei der Schlussprüfung (2026-12-15) meldet `list_controls` für beide
Kataloge weiterhin „Project SPECHUB is not subscribed“; die Abos warten auf Freigabe. Sobald sie
freigegeben sind, ist ein eigener Prüflauf nötig. Aus dieser Prüfung lässt sich für den CRA
schon ableiten:

- SBOM, Schwachstellenbehandlung und Meldestelle fehlen (`SECURITY.md`; siehe Lücke 16/17 und
  REQ-1.39).
- Sichere Voreinstellungen sind nur teilweise erfüllt (Lücken 4 und 5).
- Ein Update-Mechanismus ist vorhanden (Image, Migrationen).

## 2. Lücken (Abweichungen) mit Behebungsvorschlag

Sortiert nach Gewicht: zuerst Sicherheit mit hoher Wirkung, dann Dokumentation.

| #   | Control(s)                                                                  | Lücke                                                                                                                                                                    | Vorschlag                                                                                                                                   |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | ASVS V6.3.3                                                                 | Lokale Konten haben nur einen Faktor (Passwort). Bei OIDC wird MFA nicht geprüft.                                                                                        | TOTP oder WebAuthn für lokale Konten, pro Workspace erzwingbar; bei OIDC optional acr/amr prüfen                                            |
| 2   | ASVS V11.4.2                                                                | scrypt mit N=2^15 liegt unter der OWASP-Empfehlung (N=2^17, r=8, p=1)                                                                                                    | Parameter anheben; vorhandene Hashes beim nächsten Login neu berechnen (das Format trägt die Parameter schon)                               |
| 3   | ASVS V6.2.4, V6.2.12, V6.1.2, V6.2.11                                       | Die Sperrliste hat nur rund 30 Passwörter. Es gibt keine Prüfung gegen geleakte Passwörter und keine Kontextwortliste.                                                   | Top-Liste mit mindestens 10.000 Einträgen (≥ 12 Zeichen) offline prüfen; optional HIBP k-Anonymity; konfigurierbare Kontextwörter           |
| 4   | ASVS V4.1.3, V15.3.4                                                        | `trustProxy: true` vertraut jedem `X-Forwarded-For`; compose veröffentlicht den App-Port. Dadurch lässt sich die IP fälschen und das IP-Rate-Limit umgehen.              | `TRUST_PROXY` (Liste oder Hops), Standard aus; Ports in compose an 127.0.0.1 binden                                                         |
| 5   | ASVS V13.2.3                                                                | `POSTGRES_PASSWORD` hat den Standardwert `spechub`                                                                                                                       | `${POSTGRES_PASSWORD:?}`; Start in Produktion mit Standardpasswort verweigern                                                               |
| 6   | ASVS V13.2.2                                                                | App und MCP nutzen denselben DB-Benutzer, und der ist Owner. Er kann den Audit-Trigger entfernen (ADR-9 trennt die Rollen nur „where configured“).                       | Getrennte Rollen für Migration und Laufzeit, in compose vorkonfiguriert                                                                     |
| 7   | ASVS V3.3.1, V3.3.3                                                         | Das Sitzungs-Cookie hat kein `__Host-`-Präfix                                                                                                                            | Bei HTTPS `__Host-spechub_session` verwenden                                                                                                |
| 8   | ASVS V14.2.2, V14.3.2                                                       | Nur Antworten mit Secrets setzen `Cache-Control: no-store`                                                                                                               | Globaler Hook für `/api` und `/auth`                                                                                                        |
| 9   | ASVS V2.4.1                                                                 | Lesezugriffe und Schreibzugriffe über Sitzungen haben kein Rate-Limit; das Limit lebt nur im Speicher je Instanz                                                         | Limit pro Akteur für alle `/api`- und `/mcp`-Aufrufe, eigenes Limit für Export und Suche                                                    |
| 10  | ASVS V13.2.4, V13.2.5                                                       | Ausgehende Verbindungen sind nur per Sperrliste geschützt, es gibt keine Allowlist                                                                                       | `OUTBOUND_ALLOWED_HOSTS` für Webhooks und Update-Quellen                                                                                    |
| 11  | ASVS V12.3.1, V12.3.3, V12.3.4                                              | Intern unverschlüsselt (Proxy→App, App/MCP→PostgreSQL)                                                                                                                   | `sslmode=verify-full` dokumentieren und unterstützen; Compose-Variante mit TLS                                                              |
| 12  | ASVS V16.3.1, V16.3.2                                                       | Fehlgeschlagene Logins und 403 landen nur als generische Request-Logzeile im Log                                                                                         | Eigene Ereignisse `auth.failed` und `authz.denied` mit Akteur bzw. Konto                                                                    |
| 13  | ASVS V7.5.1                                                                 | Ein API-Schlüssel lässt sich ohne erneute Authentisierung anlegen                                                                                                        | Passwort bzw. OIDC `prompt=login` vor der Erstellung verlangen                                                                              |
| 14  | ASVS V7.5.2, V7.4.5, V7.1.2                                                 | Keine Sitzungsübersicht; Admins können Sitzungen nicht beenden (nur durch Deaktivieren); parallele Sitzungen nicht geregelt                                              | Sitzungsliste für den Benutzer; Admin-Aktion „Sitzungen beenden“; Regel dokumentieren                                                       |
| 15  | ASVS V7.1.3, V7.6.1                                                         | Zusammenspiel von SpecHub- und IdP-Sitzung nicht dokumentiert, kein RP-Logout                                                                                            | Dokumentation; optional `end_session_endpoint` und `max_age`                                                                                |
| 16  | ASVS V15.1.1, V15.2.1, V15.1.2                                              | Keine Behebungsfristen; `npm audit` läuft nicht in der CI; kein SBOM                                                                                                     | Fristen festlegen, `npm audit` und Image-Scan in der CI, SBOM nach CycloneDX je Release (auch für den CRA)                                  |
| 17  | ASVS V11.1.1, V11.1.2, V14.1.1, V14.1.2, V14.2.4, V15.1.3, V16.1.1, V16.3.3 | Sicherheitsdokumentation fehlt: Krypto-Inventar und Schlüssel-Lebenszyklus, Datenklassifizierung, Log-Inventar und Sicherheitsereignisse, ressourcenintensive Funktionen | Neues `docs/security.md`                                                                                                                    |
| 18  | DSGVO Art. 17 (und Art. 5)                                                  | Benutzer lassen sich nur deaktivieren. Das unveränderliche Audit-Log speichert E-Mail und Namen im Klartext (`userSnapshot`). Es gibt keine Aufbewahrungsfristen.        | Funktion „Benutzer anonymisieren“; Audit-Log nur mit Personen-IDs oder Crypto-Shredding; konfigurierbare Aufbewahrungsfristen und Löschjobs |
| 19  | DSGVO Art. 16                                                               | Name und E-Mail lokaler Konten lassen sich nicht berichtigen                                                                                                             | Benutzer darf den Anzeigenamen ändern, der Admin die E-Mail (mit Re-Auth), auditiert                                                        |
| 20  | DSGVO Art. 13                                                               | Kein konfigurierbarer Link zu Datenschutzhinweisen oder Impressum                                                                                                        | `PRIVACY_URL` und `IMPRINT_URL` auf der Login-Seite und im Footer                                                                           |

Zum Bündeln geeignet: 1, 13 und 14 bilden das Paket „Authentisierung“; 4, 5, 6 und 11 das Paket
„Betriebshärtung compose“; 16 und 17 das Paket „Sicherheitsdokumentation und Lieferkette“
(passt zum CRA).

### Vorgeschlagene neue Anforderungen (SPEC-1-Stil, Englisch wie SPEC-1)

Nur Vorschläge. Sie werden **nicht** per `propose_spec_change` eingereicht; das entscheidet der Mensch.

```markdown
### REQ-1.33 [Must]

Local accounts support a second factor: TOTP (RFC 6238) and WebAuthn/passkeys. A workspace admin
can require a second factor for all local accounts or for workspace admins only. Recovery codes
are shown once and stored hashed; a password reset by link does not bypass the second factor.
For OIDC users the installation can require specific `acr`/`amr` values. Creating a personal API
key or changing a factor requires re-authentication within the last 5 minutes.

#### AC-1.33.1

Given a workspace that requires a second factor, when a local user signs in with the correct
password but without a valid TOTP code, then no session is created and the attempt is logged.

#### AC-1.33.2

Given a signed-in user whose last authentication is older than 5 minutes, when they create a
personal API key, then SpecHub asks for re-authentication first.
```

```markdown
### REQ-1.34 [Must]

Password policy follows OWASP ASVS 5.0 level 2: scrypt parameters at least N=2^17, r=8, p=1
(older hashes are upgraded on the next successful sign-in); new passwords are checked offline
against a bundled list of at least 10,000 common passwords of the minimum length and against a
configurable list of context words (product name, workspace and organisation names); optionally
against breached passwords via k-anonymity (can be switched off for offline installations).

#### AC-1.34.1

Given a user with an N=2^15 hash, when they sign in successfully, then the stored hash uses the
current parameters.

#### AC-1.34.2

Given the context word "acme", when a user sets the password "acme-acme-2027", then it is rejected
with VALIDATION_FAILED.
```

```markdown
### REQ-1.35 [Must]

Secure deployment defaults: the app trusts `X-Forwarded-*` only from configured proxies
(`TRUST_PROXY`, default off); docker compose publishes ports on 127.0.0.1 only and has no default
database password; the runtime database role cannot alter or drop tables and triggers
(migrations run with a separate owner role); `DATABASE_URL` with `sslmode=verify-full` is
supported and documented. The session cookie uses the `__Host-` prefix on HTTPS. All `/api` and
`/auth` responses carry `Cache-Control: no-store`.

#### AC-1.35.1

Given `TRUST_PROXY` is unset, when a client sends `X-Forwarded-For: 1.2.3.4`, then rate limits
and logs use the socket address.

#### AC-1.35.2

Given `NODE_ENV=production` and no `POSTGRES_PASSWORD`, when `docker compose up` runs, then it
fails with an explanatory message.

#### AC-1.35.3

Given the runtime role, when it executes `drop trigger` on `audit_log`, then PostgreSQL refuses.
```

```markdown
### REQ-1.36 [Must]

Rate limits apply per actor (session, agent token, API key) to all REST and MCP calls, with
separate, lower limits for expensive operations (exports, search, context bundles, bulk
proposals). Outgoing requests (webhooks, catalog update sources) can be restricted to an
allowlist of hosts (`OUTBOUND_ALLOWED_HOSTS`).

#### AC-1.36.1

Given a read limit of N per minute, when a session performs N+1 audit exports within a minute,
then the last one gets 429 RATE_LIMITED with Retry-After.
```

```markdown
### REQ-1.37 [Must]

Security events are logged as dedicated JSON events without secrets: failed sign-ins
(`auth.failed`: method, account id if known, client IP), denied authorizations (`authz.denied`:
actor, permission, object), CSRF header missing, rate limit exceeded, account locked. Users see
their active sessions (created, last seen, user agent) and can end single sessions; workspace
admins can end all sessions of a user or of all users (audited).

#### AC-1.37.1

Given a wrong password, when a local sign-in fails, then one log line with event `auth.failed`
and without the password is written.

#### AC-1.37.2

Given two sessions of a user, when the user ends one in the session list, then only that
session is rejected afterwards.
```

```markdown
### REQ-1.38 [Must]

Personal data can be corrected and erased: users edit their display name, workspace admins edit
e-mail addresses of local accounts (audited). A workspace admin can anonymise a disabled user:
name and e-mail are replaced by a placeholder and the audit log keeps only the user id (audit
entries reference persons by id; personal fields are not stored in clear text in before/after).
Retention periods are configurable for app-side technical data (sessions, outbox, deliveries,
one-time links) and deleted by a job. The login page and footer link to the operator's privacy
notice and imprint (`PRIVACY_URL`, `IMPRINT_URL`).

#### AC-1.38.1

Given an anonymised user, when the audit log is exported, then neither the former name nor the
e-mail address appears and the hash chain still verifies.
```

```markdown
### REQ-1.39 [Must]

Security documentation and supply chain: `docs/security.md` contains the crypto inventory and
key lifecycle (incl. rotation of SESSION_SECRET and WEBHOOK_SECRET_KEY), data classification
with protection requirements and retention, log inventory and security events, resource-heavy
functions and their limits, and remediation time frames for vulnerable dependencies (critical
7 days, high 30 days). CI runs `npm audit --omit=dev` and an image scan, and every release
publishes a CycloneDX SBOM for the npm dependencies and the container image. A `SECURITY.md`
describes how to report vulnerabilities (CRA Annex I part II).

#### AC-1.39.1

Given a high-severity advisory in a production dependency, when CI runs, then the job fails.
```

## 3. Empfehlung: BSIGSPP, NIST80053 und EUAIACTDE eingrenzen

Die Kataloge sind vollständig abonniert (1001, 1014 und 126 Controls). Für dieses Produkt habe
ich **keine** Zuordnungen vorgeschlagen.

### BSI Grundschutz++ (BSIGSPP): behalten (etwa 15 Gruppen)

- **DEV** (alle: DEV.1–DEV.7) für Security by Design, Härtung, Code, Updates, Freigabe und
  Bereitstellung.
- **BER.1–BER.7** für Identitäten, Zugangskonten, Berechtigungen, Authentisierungsmittel,
  Passwörter und Schlüsselmanagement.
- **KONF.5** Authentifizierung, **KONF.6** Rollen/Berechtigungen, **KONF.8** Sicherheitsupdates,
  **KONF.10** Konfiguration von Anwendungen, **KONF.13** Senden/Empfangen von Nachrichten
  (Webhooks), **KONF.14** verteilte Anwendungen (App/MCP/DB), **KONF.15** Ressourcenauslastung.
- **DET.3** Protokollierung und **DET.5** Schwachstellenmanagement.
- **TEST.1–TEST.5** für Änderungen und Tests (passt zum Freigabemodell).
- **NOT.4** Datensicherung (Backup-Anleitung) und **ASST.7** Löschen/Vernichten (DSGVO-Lücke).

Abbestellen: GEB, PERS, SENS, BES, DLS, GC, PERF, VRB, UMS, STM, RISK, REA, ARCH, ASST außer
ASST.7, NOT.1–3, DET.1/2/4/6 und die übrigen KONF-Gruppen. Sie richten sich an die Organisation
bzw. das ISMS des Betreibers.

### NIST SP 800-53 Rev. 5 (NIST80053): behalten

- **ac** (Access Control), **ia** (Identification and Authentication), **au** (Audit and
  Accountability), **sc** (System and Communications Protection), **si** (System and Information
  Integrity).
- **sa** nur als Entwicklungsteil, vor allem sa-8 (Security Engineering), sa-10, sa-11, sa-15 und
  sa-22.
- **sr** (Supply Chain: SBOM, Herkunft der Komponenten).
- **cm** (Configuration Management, sichere Voreinstellungen).
- **pt** (PII Processing and Transparency, deckt sich mit der DSGVO).
- Optional einzeln: cp-9/cp-10 (Backup/Recovery) und ra-5 (Vulnerability Monitoring).

Abbestellen: at, ca, ir, ma, mp, pe, pl, pm, ps sowie ra und cp außer den genannten.

Falls SpecHub eine Abo-Eingrenzung auf Control-Ebene erlaubt, sollten innerhalb der Gruppen
zusätzlich die Enhancements (z. B. ac-2(x)) gefiltert werden. Ich habe nicht geprüft, ob das geht.

### EU AI Act (EUAIACTDE)

- SpecHub ist selbst kein KI-System im Sinne von Art. 3 Nr. 1: keine Inferenz, kein Modell. Es
  liefert KI-Agenten nur Kontext und erzwingt menschliche Freigaben.
- Empfehlung: **abbestellen**. Wer die Einordnung dokumentieren will, behält nur **Ch.I**
  (Art. 1–4: Begriff „KI-System“ und Art. 4 KI-Kompetenz der nutzenden Organisation) und hält dort
  per „nicht anwendbar“ fest, dass SpecHub kein KI-System ist.
- Hochrisiko (Ch.III), GPAI (Ch.V) und die Governance- und Behördenkapitel sind nicht einschlägig.

## 4. Offene Fragen an den Menschen

1. **Sammel-Annahme:** ADR-33 sieht dafür eine neue Anforderung vor (SPEC-2). Sollen die rund
   340 „nicht anwendbar“-Vorschläge (vor allem ASVS Stufe 3 und DSGVO-Behördenartikel) gesammelt
   angenommen werden, sobald es die Funktion gibt?
2. **MFA:** Soll der zweite Faktor für lokale Konten Must sein (REQ-1.33), oder reicht für
   produktive Installationen „OIDC mit MFA beim IdP“ als dokumentierte Abweichung?
3. **Audit-Log und DSGVO Art. 17:** Wie sollen Unveränderlichkeit und Hashkette (ADR-9) gegen
   Löschpflichten abgewogen werden? Möglich sind Personen-IDs mit Anonymisierung der
   Stammdaten oder Crypto-Shredding. Das ist eine eigene ADR wert.
4. **Betreiber oder Produkt:** Ich habe TLS-Terminierung, HTTP→HTTPS, Secret-Store und
   SIEM-Weiterleitung als „nicht anwendbar (Betreiberaufgabe)“ vorgeschlagen. Sollen sie
   stattdessen projektweit anwendbar sein, mit Verweis auf `docs/operations.md`?
5. **Spec-Änderung:** Sollen die vorgeschlagenen REQ-1.33–1.39 als `propose_spec_change`
   eingereicht werden (ADR-33: „Lücken als Abweichung und als Spec-Änderung“)? Ich habe das
   bewusst nicht getan.
6. **CRADE und WCAG22:** Wer gibt die Abos frei? Danach ist ein eigener Prüflauf nötig; für WCAG
   wäre ein UI-Audit (Playwright und axe) sinnvoll, nicht nur Code-Lektüre.

## 5. Methodik und Grenzen

- Die Bewertung beruht nur auf statischer Lektüre von Code und Dokumentation. Es gab keinen
  Penetrationstest und keine Laufzeitprüfung der Header gegen die Live-Instanz.
- „Anwendbar“ bedeutet: Die Umsetzung ist im Code bzw. in den Dokumenten belegt (Pfade stehen in
  der jeweiligen Notiz). Tests sind genannt, wo sie existieren.
- Zuordnungen nutzen nur REQ-1.1–1.30 (freigegeben). Wo keine einzelne Anforderung passt, ist
  der Scope projektweit.
