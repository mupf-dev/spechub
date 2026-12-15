---
id: ADR-26
title: Crypto-shredding of personal data in the append-only audit log
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.38, REQ-1.18]
decider: mupf-dev
date: 2026-12-15
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-26: Crypto-shredding of personal data in the append-only audit log

## Context

Implements the decision recorded in SpecHub as ADR-35 (SpecHub project) for REQ-1.38. The
self-assessment of 2026-12-15 (`docs/compliance/self-assessment-2026-12-15.md`, rows 18–20)
found that users could only be disabled, that the immutable audit log stores names and e-mail
addresses in clear text (`userSnapshot`, `actor_label`) and that there were no retention
periods (DSGVO Art. 5, 13, 16, 17).

ADR-9 makes the audit log append-only (a trigger forbids UPDATE, DELETE, TRUNCATE) and
hash-chained: every entry's SHA-256 covers its columns and the previous hash, and
`GET /api/v1/audit/verify` recomputes the chain. Erasing a person by deleting or rewriting
entries would break both. Keeping clear text forever contradicts Art. 17.

## Options

### Person ids only, names resolved from `users` at read time

**Pros**

- Simple; erasing the `users` row anonymises every read.

**Cons**

- Domain snapshots in `before`/`after` already copy names and e-mail addresses (invitations,
  e-mail corrections, chat-decision origins, deviation approvals); removing them would make the
  log useless as evidence of *what* changed.
- Existing entries contain clear text that would stay.

### Crypto-shredding: personal fields encrypted per person (chosen)

**Pros**

- Entries stay complete and immutable; the hash covers only ciphertext, so the chain verifies
  before and after erasure.
- Erasure is one key deletion (O(1)), independent of how many entries mention the person.

**Cons**

- Needs a master key (`PERSONAL_DATA_KEY`) that must be kept safe and backed up separately.
- Which values are personal must be recognised; free text is not covered (below).

## Decision

**Keys.**

- Every person (user id) gets a random 256-bit **person key** on first use, stored in
  `person_keys`, wrapped with AES-256-GCM under a **key-encryption key (KEK)** derived from
  `PERSONAL_DATA_KEY` with HKDF-SHA256 (`info = spechub/personal-data/kek/v1`). The person id is
  the additional authenticated data, so a wrapped key cannot be moved to another person.
  `kek_id` (a hash of the KEK, never the key) identifies the KEK.
- `PERSONAL_DATA_KEY` (at least 32 characters, e.g. `openssl rand -base64 48`) is required with
  `NODE_ENV=production`; the app refuses to start without it. In development a key is derived
  from `SESSION_SECRET` (or a fixed public value if that is unset too) and the server logs a
  warning; it offers no protection.
- **Rotation:** set the new value as `PERSONAL_DATA_KEY`, the old one in
  `PERSONAL_DATA_KEY_PREVIOUS` (comma list), restart, run
  `node packages/server/src/cli.ts rotate-personal-data-key` (re-wraps every person key), then
  remove the old value. Only the small person keys are re-wrapped; audit entries are untouched.
- **Loss:** without `PERSONAL_DATA_KEY` personal fields of the audit log read as
  "Unreadable (#…)" (UI: "Nicht lesbar"); the chain still verifies. Back the key up outside the database backup
  (a database dump plus the key is what an attacker needs; the dump alone shows ciphertext).

**Entry format 2.**

- `appendAudit` encrypts personal values with the person key (AES-256-GCM, random IV, person id
  as additional data) *before* hashing. Encrypted values are stored as `{"$pii": "pii1.<person
  id>.<iv>.<tag>.<ciphertext>"}` in `before`/`after` and as the bare token in `actor_label`.
  The hash (format 2) covers exactly the stored ciphertext plus `format` and `legacy_hash`.
- What is personal (structural rules, `packages/core/src/audit-pii.ts`, applied to every
  service without changing it): the label of a human actor; `email`, `displayName`,
  `display_name`, `label`, `humanEmail`, `humanName` of an object with `userId`/`user_id` (or of
  the top-level document of an entry about a user); `<x>Label`/`<x>Name`/`<x>Email` next to
  `<x>UserId` (also the `_label` forms); and strings under person-ish keys (`…By`, `…Label`,
  `owner`, `author`, `assignee`, `decider`, `email`, …, including arrays such as `approvedBy`)
  that equal a value found for a person of the same entry, or the name or e-mail of exactly one
  user.
- Values of a person that is already erased are written as `pii1.<id>.-` (no ciphertext); a new
  key is never created for an erased person.
- Reading (UI, REST list, history, CSV/JSON export, catalog history) decrypts with the person
  keys of the page (AC-1.38.2); without a key the value reads as the neutral marker
  `{ "erased": true, "label": "Erased person (#<first 8 characters of the id>)" }` (actor:
  `actor.erased`), which the web UI translates ("Gelöschte Person (#…)") (AC-1.38.1).

**Erasure.**

`POST /api/v1/admin/users/{id}/erase` (workspace admin, browser session with a recent
re-authentication per REQ-1.33, user must be disabled, not oneself, body `confirm` = the exact
display name): replaces display name and e-mail of the
user row by the placeholder and `null`, replaces the login subject (local: `erased:<id>`;
OIDC/dev: `erased:<sha256(issuer, subject)>`, which blocks a new sign-in of the same identity
without revealing it), ends sessions, deletes one-time links and second factors (TOTP,
passkeys, recovery codes), revokes API keys and agent mandates, replaces the person's name in label columns of other tables (authors, deciders,
requesters, approver lists, outbox payloads), writes `user.erased` (no clear text; counts only)
and finally deletes the wrapped person key (tombstone row with `erased_at`). Irreversible.
Approved revisions stay frozen except for `author_label` and `approved_by` (the frozen-revision
trigger now allows label-only updates).

**Existing entries (format 1): explicit conversion, not a silent re-hash.**

Re-computing the chain over rewritten entries would let anyone with database access forge a
"valid" history. Migration `0016_person_keys` therefore converts format-1 entries only under
these conditions, in one transaction:

1. The complete format-1 chain is verified with the ADR-9 rules first. A broken chain aborts
   the migration and the server start; nothing is converted.
2. Each entry's personal fields are encrypted with the rules above; its **original hash is kept
   in `legacy_hash`**; its new hash (format 2) covers the encrypted content and `legacy_hash`
   and links to the new hash of its predecessor. The original `prev_hash` equals the
   predecessor's `legacy_hash` and is therefore not lost.
3. The append-only trigger is disabled only inside this transaction (table owner role) and
   re-enabled before an **anchor entry** `audit.chain_migrated` (system actor, object
   `audit_log/chain`) is appended. It records `legacyHeadHash` (the last format-1 hash),
   `convertedHeadHash` (the new hash of the last converted entry), the number of entries and
   the migration name. The anchor is part of the new chain.

Verification (`GET /api/v1/audit/verify`, CLI `verify-audit`) checks both:

- the format-2 chain over all entries (as before; `ok`, `checked`, `firstBrokenId`);
- for converted entries, the **original hash recomputed from the decrypted content** and the
  original predecessor link, as long as every person key of the entry exists
  (`legacy.recomputed`); entries of erased persons cannot be recomputed (`legacy.erased`) and
  rely on the format-2 chain and the anchor;
- the anchor's `legacyHeadHash` equals the `legacy_hash` of the last converted entry.

Operators record the head hash of the old chain before the upgrade (verify endpoint/CLI of the
old version or `select hash from audit_log order by id desc limit 1`) and compare it with
`legacyHeadHash` of the anchor afterwards: that is the out-of-band link between the two epochs.

**Correction and retention.**

- Users correct their display name (`PATCH /api/v1/me`); a corrected name is no longer
  overwritten by OIDC sign-ins. Workspace admins correct the e-mail of local accounts
  (`PATCH /api/v1/admin/users/{id}` with `email`, browser session with a recent
  re-authentication per REQ-1.33). Both are audited (`user.display_name_changed`, `user.email_changed`), the
  old and new values encrypted with the person's key.
- A daily job (in the app process, advisory lock) deletes technical data after configurable
  periods: ended sessions (`RETENTION_SESSIONS_DAYS`, default 7), finished deliveries and
  dispatched outbox events without pending deliveries (`RETENTION_OUTBOX_DAYS`, 30), used or
  expired one-time links (`RETENTION_LINKS_DAYS`, 30). Business data and the audit log are
  kept.
- `PRIVACY_URL` and `IMPRINT_URL` are linked on the login page and in the footer (Art. 13).

## Consequences

- Clear text of names and e-mail addresses no longer exists in `audit_log` (new and converted
  entries). Raw SQL on `audit_log` shows tokens; use the API, the UI or `revealAuditRows`.
- Writing an audit entry with a human actor reads (and on first use writes) `person_keys`; the
  extra query is small compared with the entry itself.
- Not covered: free text written by people (spec content, comments, chat quotes, decision
  documents) and copies outside SpecHub (webhook receivers, exports, backups). Erasure there is
  a manual, organisational process (accepted by the decider, see docs/security.md); backups age out with their rotation. Name-only label columns
  without a person id (`catalogs.created_by_label`, `control_applicability.updated_by_label`,
  `applicability_proposals.decided_by_label`) are replaced where they equal the old display
  name.
- Recognition is structural: a new service that puts a person's name under an unusual key
  without a person id next to it would store it in clear text. Tests cover the known shapes;
  new audit payloads should follow the `{ userId, label }` pattern.
- Migration 0016 needs `PERSONAL_DATA_KEY` and the table owner role when the database already
  has audit entries.
