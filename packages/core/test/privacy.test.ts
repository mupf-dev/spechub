import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { auditHash } from '../src/audit.ts';
import { protectAuditEntry, revealAuditRows } from '../src/audit-pii.ts';
import { CHAIN_MIGRATED_ACTION } from '../src/audit-legacy.ts';
import { createDb, migrateTo, migrateToLatest, type Db } from '../src/db/index.ts';
import {
  configurePersonalData,
  currentKekId,
  decryptToken,
  encryptPersonal,
  ensurePersonKeys,
  erasedPersonLabel,
  erasedToken,
  isPiiToken,
  loadPersonKeys,
  rewrapPersonKeys,
  shredPersonKey,
  unwrapPersonKey,
  wrapPersonKey,
} from '../src/personal-data.ts';
import {
  eraseWorkspaceUser,
  inviteUser,
  updateOwnProfile,
  updateWorkspaceUser,
} from '../src/services/accounts.ts';
import {
  exportAudit,
  listAudit,
  verifyAuditChain,
  verifyAuditChainUnchecked,
} from '../src/services/audit-log.ts';
import { runRetention } from '../src/services/retention.ts';
import { upsertOidcUser } from '../src/services/users.ts';
import { auditOf, ctx, db, expectCode, makeTeam, makeUser, uid } from './helpers.ts';

const KEY = process.env.PERSONAL_DATA_KEY!;
const restoreKey = () => configurePersonalData({ key: KEY });

async function text(it: AsyncIterable<string>): Promise<string> {
  let s = '';
  for await (const c of it) s += c;
  return s;
}

describe('personal data crypto (ADR-26)', () => {
  afterAll(restoreKey);

  it('wraps person keys with the KEK and binds them to the person', () => {
    restoreKey();
    const person = randomUUID();
    const key = randomBytes(32);
    const w = wrapPersonKey(person, key);
    expect(w.wrapped).toMatch(/^v1\./);
    expect(w.kekId).toBe(currentKekId());
    expect(unwrapPersonKey(person, w.wrapped, w.kekId).equals(key)).toBe(true);
    // Another person id (additional data) or a tampered ciphertext do not unwrap.
    expect(() => unwrapPersonKey(randomUUID(), w.wrapped, w.kekId)).toThrow();
    expect(() => unwrapPersonKey(person, `${w.wrapped.slice(0, -2)}AA`, w.kekId)).toThrow();
    // A different PERSONAL_DATA_KEY cannot unwrap it.
    configurePersonalData({ key: 'another-personal-data-key-0123456789abcdef' });
    expect(() => unwrapPersonKey(person, w.wrapped, w.kekId)).toThrow(/unknown personal data key/);
    restoreKey();
  });

  it('encrypts fields per person; erased or missing keys read as placeholder', () => {
    const person = randomUUID();
    const key = randomBytes(32);
    const t = encryptPersonal(person, key, 'Ada Lovelace');
    expect(isPiiToken(t)).toBe(true);
    expect(t).not.toContain('Ada');
    expect(encryptPersonal(person, key, 'Ada Lovelace')).not.toBe(t); // random IV
    expect(decryptToken(t, new Map([[person, { key }]]))).toBe('Ada Lovelace');
    expect(decryptToken(t, new Map([[person, { erased: true }]]))).toBe(erasedPersonLabel(person));
    expect(decryptToken(t, new Map())).toBe(erasedPersonLabel(person));
    expect(decryptToken(erasedToken(person), new Map([[person, { key }]]))).toBe(
      erasedPersonLabel(person),
    );
    expect(erasedPersonLabel(person)).toBe(`Erased person (#${person.slice(0, 8)})`);
    expect(decryptToken(t, new Map([[person, { key: randomBytes(32) }]]))).toMatch(
      /^Unreadable \(#/,
    );
  });

  it('rotates the KEK: previous keys unwrap, rewrap moves every key to the new KEK', async () => {
    restoreKey();
    const u = await makeUser('Rotator');
    const before = await loadPersonKeys(db, [u.userId]);
    const k0 = await ensurePersonKeys(db, [u.userId]);
    const original = k0.get(u.userId);
    expect(original && 'key' in original).toBe(true);
    const next = `rotated-personal-data-key-${uid()}-0123456789`;
    try {
      configurePersonalData({ key: next, previousKeys: [KEY] });
      const r = await rewrapPersonKeys(db);
      expect(r.rewrapped).toBeGreaterThanOrEqual(1);
      const row = await db
        .selectFrom('person_keys')
        .selectAll()
        .where('person_id', '=', u.userId)
        .executeTakeFirstOrThrow();
      expect(row.kek_id).toBe(currentKekId());
      const k1 = await loadPersonKeys(db, [u.userId]);
      const v = k1.get(u.userId);
      expect(v && 'key' in v && original && 'key' in original && v.key.equals(original.key)).toBe(
        true,
      );
      // Rotate back so the other tests (and processes) keep reading with KEY.
      configurePersonalData({ key: KEY, previousKeys: [next] });
      await rewrapPersonKeys(db);
    } finally {
      restoreKey();
    }
    expect(before.size).toBeLessThanOrEqual(1);
  });
});

describe('which audit fields are personal (ADR-26)', () => {
  it('encrypts actor label, user snapshots, {userId,label} pairs and known approver names', async () => {
    const a = await makeUser(`Alice${uid()}`);
    const b = await makeUser(`Bob${uid()}`);
    const bob = await db
      .selectFrom('users')
      .select(['email'])
      .where('id', '=', b.userId)
      .executeTakeFirstOrThrow();
    const sealed = await protectAuditEntry(db, {
      actorKind: 'human',
      actorUserId: a.userId,
      actorLabel: a.displayName,
      objectType: 'user',
      objectId: b.userId,
      before: null,
      after: {
        email: bob.email,
        displayName: b.displayName,
        method: 'oidc',
        decidedBy: { userId: a.userId, label: a.displayName },
        recordedBy: { agentId: randomUUID(), label: 'robot' },
        owner_user_id: b.userId,
        owner_label: b.displayName,
        approvedBy: [a.displayName, 'Someone unknown'],
        title: 'Plain title',
        when: new Date('2026-12-15T00:00:00Z'),
      },
    });
    const json = JSON.stringify(sealed);
    expect(json).not.toContain(a.displayName);
    expect(json).not.toContain(b.displayName);
    expect(json).not.toContain(bob.email!);
    expect(isPiiToken(sealed.actorLabel)).toBe(true);
    const after = sealed.after as Record<string, unknown>;
    expect(after.method).toBe('oidc');
    expect(after.recordedBy).toMatchObject({ label: 'robot' });
    expect((after.approvedBy as unknown[])[1]).toBe('Someone unknown');
    expect(after.when).toBe('2026-12-15T00:00:00.000Z');
    // Strings under non-personal keys stay as they are.
    expect(after.title).toBe('Plain title');
  });
});

describe('REQ-1.38 correction, erasure and the audit log', () => {
  it('AC-1.38.2: names and e-mail addresses are shown decrypted while the key exists', async () => {
    const admin = await makeUser(`Admin${uid()}`, { workspaceAdmin: true });
    const name = `Carla ${uid()}`;
    const { entries } = await auditOf(() =>
      inviteUser(ctx(admin), { email: `carla-${uid()}@example.test`, displayName: name }),
    );
    expect(entries).toHaveLength(1);
    const raw = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('id', '=', entries[0]!.id)
      .executeTakeFirstOrThrow();
    expect(raw.format).toBe(2);
    expect(JSON.stringify(raw)).not.toContain(name);
    expect(JSON.stringify(raw)).not.toContain(admin.displayName);
    const page = await listAudit(ctx(admin), null, { action: 'user.invited' }, { limit: 200 });
    const e = page.items.find((x) => x.id === raw.id)!;
    expect(e.actor.label).toBe(admin.displayName);
    expect(e.after).toMatchObject({ displayName: name, email: expect.stringMatching(/^carla-/) });
  });

  it('AC-1.38.1: an erased user is unreadable in the export and the chain still verifies', async () => {
    const admin = await makeUser(`Admin${uid()}`, { workspaceAdmin: true });
    const name = `Dora ${uid()}`;
    const email = `dora-${uid()}@example.test`;
    const invited = await inviteUser(ctx(admin), { email, displayName: name });
    const id = invited.user.id;
    // Erasure needs a disabled user and the exact display name.
    await expectCode(eraseWorkspaceUser(ctx(admin), id, { confirm: name }), 'INVALID_TRANSITION');
    await updateWorkspaceUser(ctx(admin), id, { disabled: true });
    await expectCode(eraseWorkspaceUser(ctx(admin), id, { confirm: 'dora' }), 'VALIDATION_FAILED');
    await expectCode(
      eraseWorkspaceUser(ctx(admin), admin.userId, { confirm: admin.displayName }),
      'INVALID_TRANSITION',
    );
    const before = await text(exportAudit(ctx(admin), null, { objectId: id }, 'json'));
    expect(before).toContain(name);
    expect(before).toContain(email);

    // Second factors of the person are removed as well (REQ-1.33).
    await db
      .insertInto('user_totp')
      .values({ user_id: id, secret_encrypted: 'v1.x.y.z', confirmed_at: new Date() })
      .execute();
    await db
      .insertInto('user_recovery_codes')
      .values({ user_id: id, code_hash: randomBytes(32).toString('hex') })
      .execute();
    const { entries } = await auditOf(() => eraseWorkspaceUser(ctx(admin), id, { confirm: name }));
    expect(entries[0]!.after).toMatchObject({ erased: true, removedTotp: true });
    for (const table of ['user_totp', 'user_recovery_codes'] as const) {
      const left = await db.selectFrom(table).select('user_id').where('user_id', '=', id).execute();
      expect(left, table).toEqual([]);
    }
    // API marker: erased values read { erased: true, label } (translated by the UI).
    const invitedEntry = (
      await listAudit(ctx(admin), null, { objectId: id, action: 'user.invited' }, { limit: 5 })
    ).items[0]!;
    expect(invitedEntry.after).toMatchObject({
      displayName: { erased: true, label: `Erased person (#${id.slice(0, 8)})` },
      email: { erased: true, label: `Erased person (#${id.slice(0, 8)})` },
    });
    expect(entries.map((e) => e.action)).toEqual(['user.erased']);
    expect(JSON.stringify(entries)).not.toContain(name);

    const user = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(user).toMatchObject({ display_name: erasedPersonLabel(id), email: null });
    expect(user.erased_at).not.toBeNull();
    for (const format of ['json', 'csv'] as const) {
      const out = await text(exportAudit(ctx(admin), null, { objectId: id }, format));
      expect(out).not.toContain(name);
      expect(out).not.toContain(email);
      expect(out).toContain(`Erased person (#${id.slice(0, 8)})`);
    }
    // The admin's own label stays readable.
    const after = JSON.parse(await text(exportAudit(ctx(admin), null, { objectId: id }, 'json')));
    expect(after.at(-1).actor.label).toBe(admin.displayName);
    const v = await verifyAuditChain(ctx(admin));
    expect(v).toMatchObject({ ok: true, firstBrokenId: null });

    // Later entries about the erased person never create a new key.
    await expectCode(eraseWorkspaceUser(ctx(admin), id, { confirm: name }), 'CONFLICT');
    await expectCode(
      updateWorkspaceUser(ctx(admin), id, { disabled: false }),
      'INVALID_TRANSITION',
    );
    const keys = await loadPersonKeys(db, [id]);
    expect(keys.get(id)).toEqual({ erased: true });
  });

  it('an erased OIDC identity cannot sign in again as a new user', async () => {
    const admin = await makeUser(`Admin${uid()}`, { workspaceAdmin: true });
    const subject = `erin-${uid()}`;
    const row = await upsertOidcUser(db, {
      issuer: 'https://issuer.test',
      subject,
      email: `${subject}@example.test`,
      displayName: 'Erin',
    });
    await updateWorkspaceUser(ctx(admin), row.id, { disabled: true });
    await eraseWorkspaceUser(ctx(admin), row.id, { confirm: 'Erin' });
    await expectCode(
      upsertOidcUser(db, {
        issuer: 'https://issuer.test',
        subject,
        email: `${subject}@example.test`,
        displayName: 'Erin',
      }),
      'FORBIDDEN',
    );
  });

  it('correction: users edit their display name (kept across OIDC sign-ins), audited', async () => {
    const u = await makeUser(`Fritz${uid()}`);
    const subject = await db
      .selectFrom('users')
      .select(['subject', 'email'])
      .where('id', '=', u.userId)
      .executeTakeFirstOrThrow();
    const { entries } = await auditOf(() =>
      updateOwnProfile(ctx(u), { displayName: '  Fritz Corrected ' }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'user.display_name_changed',
      actor_label: 'Fritz Corrected',
      before: { displayName: u.displayName },
      after: { displayName: 'Fritz Corrected' },
    });
    const again = await upsertOidcUser(db, {
      issuer: 'https://issuer.test',
      subject: subject.subject,
      email: subject.email,
      displayName: 'IdP Name',
    });
    expect(again.display_name).toBe('Fritz Corrected');
    await expectCode(updateOwnProfile(ctx(u), { displayName: '   ' }), 'VALIDATION_FAILED');
  });

  it('correction: workspace admins edit the e-mail of local accounts only, audited', async () => {
    const admin = await makeUser(`Admin${uid()}`, { workspaceAdmin: true });
    const old = `gina-${uid()}@example.test`;
    const { user } = await inviteUser(ctx(admin), { email: old, displayName: 'Gina' });
    const next = `gina.new-${uid()}@example.test`;
    const { entries } = await auditOf(() =>
      updateWorkspaceUser(ctx(admin), user.id, { email: next.toUpperCase() }),
    );
    expect(entries.map((e) => [e.action, e.before, e.after])).toEqual([
      ['user.email_changed', { email: old }, { email: next }],
    ]);
    const row = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ email: next, subject: next });
    const raw = await db
      .selectFrom('audit_log')
      .select(['before', 'after'])
      .where('id', '=', entries[0]!.id)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(raw)).not.toContain('gina');
    // OIDC users: the identity provider owns the address.
    const oidc = await makeUser(`Hans${uid()}`);
    await expectCode(
      updateWorkspaceUser(ctx(admin), oidc.userId, { email: `h-${uid()}@example.test` }),
      'INVALID_TRANSITION',
    );
    // Another user's address is refused.
    const other = await inviteUser(ctx(admin), {
      email: `ida-${uid()}@example.test`,
      displayName: 'Ida',
    });
    await expectCode(updateWorkspaceUser(ctx(admin), other.user.id, { email: next }), 'CONFLICT');
  });
});

describe('migration 0016: existing format-1 entries (ADR-26)', () => {
  async function freshDb(): Promise<{ db2: Db; drop: () => Promise<void> }> {
    const adminUrl = process.env.TEST_DATABASE_URL!;
    const name = `spechub_mig_${Date.now()}_${randomBytes(3).toString('hex')}`;
    const c = new pg.Client({ connectionString: adminUrl });
    await c.connect();
    await c.query(`create database ${name}`);
    await c.end();
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const db2 = createDb(url.toString(), 1);
    return {
      db2,
      drop: async () => {
        await db2.destroy();
        const d = new pg.Client({ connectionString: adminUrl });
        await d.connect();
        await d.query(`drop database if exists ${name} with (force)`);
        await d.end();
      },
    };
  }

  /** Writes clear-text entries exactly like appendAudit did before ADR-26. */
  async function legacyEntries(db2: Db, tamper = false) {
    const ws = await sql<{
      id: string;
    }>`insert into workspaces (name) values ('W') returning id`.execute(db2);
    const wsId = ws.rows[0]!.id;
    const mk = async (name: string, email: string) =>
      (
        await sql<{
          id: string;
        }>`insert into users (workspace_id, issuer, subject, email, display_name)
          values (${wsId}, 'local', ${email}, ${email}, ${name}) returning id`.execute(db2)
      ).rows[0]!.id;
    const ana = await mk('Ana Legacy', 'ana@legacy.test');
    const ben = await mk('Ben Legacy', 'ben@legacy.test');
    const docs = [
      {
        actor: ana,
        label: 'Ana Legacy',
        action: 'user.invited',
        object: ben,
        after: { email: 'ben@legacy.test', displayName: 'Ben Legacy', method: 'local' },
      },
      {
        actor: ben,
        label: 'Ben Legacy',
        action: 'user.password_changed',
        object: ben,
        after: { endedSessions: 0 },
      },
      {
        actor: null,
        label: 'system',
        action: 'user.locked',
        object: ana,
        after: { lockedUntil: '2026-12-01T00:00:00.000Z', failedLogins: 10 },
      },
    ];
    let prev: string | null = null;
    const hashes: string[] = [];
    for (const [i, d] of docs.entries()) {
      const row = {
        at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)),
        project_id: null,
        actor_kind: d.actor ? 'human' : 'system',
        actor_user_id: d.actor,
        actor_agent_id: null,
        actor_token_id: null,
        actor_label: d.label,
        action: d.action,
        object_type: 'user',
        object_id: d.object,
        before: null,
        after: d.after,
        request_id: null,
        prev_hash: prev,
      };
      let hash = auditHash(row);
      if (tamper && i === 1) hash = '0'.repeat(64);
      await sql`insert into audit_log (at, project_id, actor_kind, actor_user_id, actor_agent_id,
          actor_token_id, actor_label, action, object_type, object_id, before, after, request_id,
          prev_hash, hash)
        values (${row.at}, null, ${row.actor_kind}, ${row.actor_user_id}, null, null,
          ${row.actor_label}, ${row.action}, ${row.object_type}, ${row.object_id}, null,
          ${JSON.stringify(row.after)}::jsonb, null, ${prev}, ${hash})`.execute(db2);
      prev = hash;
      hashes.push(hash);
    }
    return { ana, ben, hashes };
  }

  it('converts the entries, keeps the old hashes and anchors the old and the new head', async () => {
    restoreKey();
    const { db2, drop } = await freshDb();
    try {
      await migrateTo(db2, '0013_working_agreement');
      const { ana, ben, hashes } = await legacyEntries(db2);
      const applied = await migrateToLatest(db2);
      expect(applied).toContain('0016_person_keys');

      const rows = await db2.selectFrom('audit_log').selectAll().orderBy('id').execute();
      expect(rows).toHaveLength(4);
      expect(rows.map((r) => r.format)).toEqual([2, 2, 2, 2]);
      expect(rows.slice(0, 3).map((r) => r.legacy_hash)).toEqual(hashes);
      const raw = JSON.stringify(rows);
      for (const s of ['Ana Legacy', 'Ben Legacy', 'ana@legacy.test', 'ben@legacy.test']) {
        expect(raw).not.toContain(s);
      }
      const anchor = rows[3]!;
      expect(anchor).toMatchObject({ action: CHAIN_MIGRATED_ACTION, actor_kind: 'system' });
      expect(anchor.after).toMatchObject({
        convertedEntries: 3,
        legacyHeadHash: hashes[2],
        convertedHeadHash: rows[2]!.hash,
        fromFormat: 1,
        toFormat: 2,
      });
      // The trigger is active again.
      await expect(
        sql`update audit_log set action = 'x' where id = ${rows[0]!.id}`.execute(db2),
      ).rejects.toThrow(/append-only/);

      const clear = await revealAuditRows(db2, rows);
      expect(clear[0]).toMatchObject({
        actor_label: 'Ana Legacy',
        after: { email: 'ben@legacy.test', displayName: 'Ben Legacy', method: 'local' },
      });
      expect(await verifyAuditChainUnchecked(db2)).toEqual({
        ok: true,
        checked: 4,
        firstBrokenId: null,
        legacy: { entries: 3, recomputed: 3, erased: 0 },
      });

      // Erasing Ben: his old entries can no longer be recomputed, the chain still verifies.
      await shredPersonKey(db2, ben);
      expect(await verifyAuditChainUnchecked(db2)).toEqual({
        ok: true,
        checked: 4,
        firstBrokenId: null,
        legacy: { entries: 3, recomputed: 1, erased: 2 },
      });
      const after = await revealAuditRows(db2, rows);
      expect(after[0]!.actor_label).toBe('Ana Legacy');
      expect(JSON.stringify(after)).not.toContain('Ben Legacy');
      expect(ana).not.toBe(ben);
    } finally {
      await drop();
    }
  });

  it('refuses to convert a broken format-1 chain (the migration is rolled back)', async () => {
    const { db2, drop } = await freshDb();
    try {
      await migrateTo(db2, '0013_working_agreement');
      await legacyEntries(db2, true);
      await expect(migrateToLatest(db2)).rejects.toThrow(/chain is broken/);
      const cols = await sql<{ n: string }>`select count(*) as n from information_schema.columns
        where table_name = 'audit_log' and column_name = 'format'`.execute(db2);
      expect(Number(cols.rows[0]!.n)).toBe(0);
    } finally {
      await drop();
    }
  });
});

describe('retention of technical data (REQ-1.38)', () => {
  it('deletes ended sessions, finished deliveries, dispatched events and old links', async () => {
    const u = await makeUser(`Ret${uid()}`);
    const now = new Date();
    const day = 86_400_000;
    const ago = (d: number) => new Date(now.getTime() - d * day);
    const sid = () => randomBytes(16).toString('hex');
    const [oldS, idleS, liveS] = [sid(), sid(), sid()];
    await db
      .insertInto('sessions')
      .values([
        {
          id_hash: oldS,
          user_id: u.userId,
          expires_at: ago(10),
          last_seen_at: ago(11),
          created_at: ago(11),
        },
        {
          id_hash: idleS,
          user_id: u.userId,
          expires_at: new Date(now.getTime() + day),
          last_seen_at: ago(9),
          created_at: ago(9),
        },
        {
          id_hash: liveS,
          user_id: u.userId,
          expires_at: new Date(now.getTime() + day),
          last_seen_at: ago(0),
          created_at: ago(0),
        },
      ])
      .execute();
    const tok = (kind: 'invite' | 'reset', expires: Date, used: Date | null) => ({
      kind,
      token_hash: randomBytes(32).toString('hex'),
      user_id: u.userId,
      created_at: ago(40),
      expires_at: expires,
      used_at: used,
    });
    const links = await db
      .insertInto('account_tokens')
      .values([
        tok('invite', ago(31), null),
        tok('reset', ago(1), ago(35)),
        tok('reset', new Date(now.getTime() + day), null),
      ])
      .returning('id')
      .execute();
    const team = await makeTeam();
    const project = await db
      .selectFrom('projects')
      .select('id')
      .where('key', '=', team.key)
      .executeTakeFirstOrThrow();
    const ev = (dispatched: Date | null) => ({
      project_id: project.id,
      type: 'spec.revision.approved',
      payload: JSON.stringify({ actor: { kind: 'system', label: 'system' } }),
      created_at: ago(60),
      dispatched_at: dispatched,
    });
    const events = await db
      .insertInto('domain_events')
      .values([ev(ago(40)), ev(ago(40)), ev(ago(1)), ev(null)])
      .returning('id')
      .execute();
    await db
      .insertInto('adapter_deliveries')
      .values([
        {
          adapter_id: 'test',
          event_id: events[0]!.id,
          status: 'succeeded',
          created_at: ago(40),
          delivered_at: ago(40),
        },
        { adapter_id: 'test', event_id: events[1]!.id, status: 'pending', created_at: ago(40) },
      ])
      .execute();
    const r = await runRetention(db, now, {
      sessionsDays: 7,
      outboxDays: 30,
      linksDays: 30,
      sessionIdleMinutes: 120,
    });
    expect(r).not.toBeNull();
    expect(r!.sessions).toBeGreaterThanOrEqual(2);
    expect(r!.links).toBeGreaterThanOrEqual(2);
    const left = await db
      .selectFrom('sessions')
      .select('id_hash')
      .where('id_hash', 'in', [oldS, idleS, liveS])
      .execute();
    expect(left.map((x) => x.id_hash)).toEqual([liveS]);
    const linksLeft = await db
      .selectFrom('account_tokens')
      .select('id')
      .where(
        'id',
        'in',
        links.map((l) => l.id),
      )
      .execute();
    expect(linksLeft.map((x) => x.id)).toEqual([links[2]!.id]);
    const eventsLeft = await db
      .selectFrom('domain_events')
      .select('id')
      .where(
        'id',
        'in',
        events.map((e) => e.id),
      )
      .orderBy('seq')
      .execute();
    // The old dispatched event with a finished delivery is gone; pending, recent and
    // undispatched events stay.
    expect(eventsLeft.map((e) => e.id)).toEqual(events.slice(1).map((e) => e.id));
    expect(r!.adapterDeliveries).toBeGreaterThanOrEqual(1);
  });
});
