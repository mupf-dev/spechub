import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor, HumanActor } from '../src/actor.ts';
import { addCatalogComment, resolveCatalogThread } from '../src/services/catalog-comments.ts';
import {
  approveCatalogRevision,
  createCatalog,
  createCatalogRevision,
  diffCatalogRevisions,
  editCatalogRevision,
  getCatalog,
  getCatalogHistory,
  getCatalogRevision,
  getControl,
  listCatalogs,
  proposeCatalogChange,
  rejectCatalogRevision,
  setAgentCatalogScope,
  submitCatalogRevision,
  updateCatalog,
  withdrawCatalogRevision,
} from '../src/services/catalogs.ts';
import {
  confirmChatDecision,
  grantCatalogMandate,
  listChatDecisions,
  recordCatalogChatDecision,
  revokeCatalogMandate,
} from '../src/services/chat-decisions.ts';
import { getMe } from '../src/services/agents.ts';
import { search } from '../src/services/search.ts';
import {
  getWorkspaceSettings,
  listWorkspaceRoles,
  setWorkspaceRole,
  updateWorkspaceSettings,
} from '../src/services/workspace.ts';
import { auditOf, ctx, db, expectCode, makeUser } from './helpers.ts';

/** Compliance catalogs, milestone 1 (SPEC-2: REQ-2.1, 2.2, 2.11, 2.14, 2.15, 2.16). */

let admin: HumanActor;
let cm: HumanActor;
let cm2: HumanActor;
let member: HumanActor;

const catalogKey = () => `C${randomBytes(4).toString('hex').toUpperCase()}`;

async function setWorkspace(s: {
  catalogApprovalMode?: 'team' | 'solo';
  catalogRequiredApprovals?: number;
  catalogChatDecisions?: 'off' | 'confirm' | 'delegation';
}) {
  const cur = await getWorkspaceSettings(ctx(admin));
  // Leave delegation first so the mode can change in any order.
  const order =
    cur.catalogChatDecisions === 'delegation' && s.catalogChatDecisions === undefined
      ? { catalogChatDecisions: 'confirm' as const, ...s }
      : s;
  return updateWorkspaceSettings(ctx(admin), order, cur.version);
}

async function catalogAgent(scope: 'read' | 'propose' | null, key: string | null) {
  const ws = await db
    .selectFrom('users')
    .select('workspace_id')
    .where('id', '=', admin.userId)
    .executeTakeFirstOrThrow();
  const a = await db
    .insertInto('agents')
    .values({ workspace_id: ws.workspace_id, name: 'catbot', created_by: admin.userId })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (scope) await setAgentCatalogScope(ctx(cm), a.id, key, scope);
  return {
    kind: 'agent',
    agentId: a.id,
    tokenId: randomUUID(),
    displayName: 'catbot',
  } satisfies AgentActor;
}

const doc = {
  metadata: { title: 'Test catalog', version: '2026' },
  groups: [
    {
      id: 'A.8',
      title: 'Technological controls',
      controls: [
        { id: 'A.8.24', title: 'Use of cryptography', statement: 'Rules for cryptography.' },
        {
          id: 'A.8.25',
          title: 'Secure development',
          statement: 'Develop securely.',
          altId: 'uuid-25',
          controls: [{ id: 'A.8.25.1', title: 'Code review', statement: 'Review code.' }],
        },
      ],
    },
  ],
  controls: [],
};

beforeAll(async () => {
  admin = await makeUser('Wanda', { workspaceAdmin: true });
  [cm, cm2, member] = await Promise.all([makeUser('Clara'), makeUser('Conny'), makeUser('Mia')]);
  await setWorkspaceRole(ctx(admin), cm.userId, 'compliance_manager', true);
  await setWorkspaceRole(ctx(admin), cm2.userId, 'compliance_manager', true);
});

beforeEach(async () => {
  await setWorkspace({
    catalogApprovalMode: 'team',
    catalogRequiredApprovals: 1,
    catalogChatDecisions: 'confirm',
  });
});

/** A catalog with revision 1 (document) in review, authored by `cm`. */
async function catalogInReview(key = catalogKey()) {
  await createCatalog(ctx(cm), { key, title: `Catalog ${key}`, kind: 'external' });
  const r = await createCatalogRevision(ctx(cm), key, { document: doc });
  await submitCatalogRevision(ctx(cm), key, 1, r.version);
  return key;
}

async function approved(key = catalogKey()) {
  await catalogInReview(key);
  await approveCatalogRevision(ctx(cm2), key, 1, 2);
  return key;
}

describe('workspace roles and settings', () => {
  it('only workspace admins grant roles and change settings; both are audited', async () => {
    const u = await makeUser('Ulla');
    await expectCode(setWorkspaceRole(ctx(cm), u.userId, 'compliance_manager', true), 'FORBIDDEN');
    const { entries } = await auditOf(() =>
      setWorkspaceRole(ctx(admin), u.userId, 'compliance_manager', true),
    );
    expect(entries.map((e) => e.action)).toEqual(['workspace.role_granted']);
    expect(entries[0]).toMatchObject({ project_id: null, object_type: 'workspace_role' });
    expect((await listWorkspaceRoles(ctx(member))).map((r) => r.userId)).toContain(u.userId);
    const me = await getMe(ctx(u));
    expect(me.kind === 'human' && me.workspaceRoles).toEqual(['compliance_manager']);
    // A workspace admin is not automatically a compliance manager (ADR-17).
    await expectCode(createCatalog(ctx(admin), { key: catalogKey(), title: 'X' }), 'FORBIDDEN');

    const s = await getWorkspaceSettings(ctx(member));
    await expectCode(
      updateWorkspaceSettings(ctx(cm), { catalogApprovalMode: 'solo' }, s.version),
      'FORBIDDEN',
    );
    await expectCode(
      updateWorkspaceSettings(ctx(admin), { catalogChatDecisions: 'delegation' }, s.version),
      'VALIDATION_FAILED',
    );
    const { entries: e2 } = await auditOf(() =>
      updateWorkspaceSettings(
        ctx(admin),
        { catalogApprovalMode: 'solo', catalogChatDecisions: 'delegation' },
        s.version,
      ),
    );
    expect(e2).toHaveLength(1);
    expect(e2[0]).toMatchObject({ action: 'workspace.settings_updated', project_id: null });
    expect(e2[0]!.after).toMatchObject({
      catalogApprovalMode: 'solo',
      catalogChatDecisions: 'delegation',
    });
  });
});

describe('catalogs and revisions', () => {
  it('creates catalogs (compliance managers), validates keys and revisions are immutable', async () => {
    const key = catalogKey();
    await expectCode(createCatalog(ctx(member), { key, title: 'T' }), 'FORBIDDEN');
    await expectCode(createCatalog(ctx(cm), { key: 'x', title: 'T' }), 'VALIDATION_FAILED');
    const { entries } = await auditOf(() =>
      createCatalog(ctx(cm), {
        key,
        title: 'EU AI Act',
        kind: 'external',
        source: { publisher: 'EU', licence: 'EU legislation', edition: '2024/1689' },
      }),
    );
    expect(entries[0]).toMatchObject({
      action: 'catalog.created',
      object_type: 'catalog',
      object_id: `CATALOG/${key}`,
      project_id: null,
    });
    await expectCode(createCatalog(ctx(cm2), { key, title: 'Again' }), 'CONFLICT');
    const c = await getCatalog(ctx(member), key);
    expect(c).toMatchObject({ key, latestApproved: null, openDrafts: 0, revisions: [] });
    expect(c.source).toMatchObject({ publisher: 'EU', textRestricted: false, url: null });
    const u = await updateCatalog(ctx(cm), key, { source: { edition: '2025' } }, c.version);
    expect(u.source).toMatchObject({ publisher: 'EU', edition: '2025' });

    const r1 = await createCatalogRevision(ctx(cm), key, { document: doc });
    expect(r1).toMatchObject({ number: 1, status: 'draft', basedOn: null });
    expect(r1.counts).toEqual({ groups: 1, controls: 3, withdrawn: 0 });
    expect(r1.controls.map((x) => x.id)).toEqual(['A.8.24', 'A.8.25', 'A.8.25.1']);
    expect(r1.controls[2]).toMatchObject({ parentControlId: 'A.8.25', groupId: 'A.8' });
    await submitCatalogRevision(ctx(cm), key, 1, r1.version);
    await expectCode(
      editCatalogRevision(ctx(cm), key, 1, [{ op: 'update_control', id: 'A.8.24', title: 'x' }], 2),
      'REVISION_IMMUTABLE',
    );
    const w = await withdrawCatalogRevision(ctx(cm), key, 1, 2);
    expect(w.status).toBe('draft');
    await submitCatalogRevision(ctx(cm), key, 1, w.version);
    const rej = await rejectCatalogRevision(ctx(cm2), key, 1, w.version + 1);
    expect(rej.status).toBe('rejected');
  });

  it('AC-2.1.1: a second control with the same ID in a revision is rejected with CONFLICT', async () => {
    const key = catalogKey();
    await createCatalog(ctx(cm), { key, title: 'ISO' });
    const r = await createCatalogRevision(ctx(cm), key, { document: doc });
    const e = editCatalogRevision(
      ctx(cm),
      key,
      1,
      [{ op: 'add_control', id: 'A.8.24', groupId: 'A.8', title: 'Duplicate' }],
      r.version,
    );
    await expect(e).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('A.8.24'),
    });
    const dupDoc = { ...doc, controls: [{ id: 'A.8.24', title: 'Top-level duplicate' }] };
    await expectCode(createCatalogRevision(ctx(cm), key, { document: dupDoc }), 'CONFLICT');
  });

  it('edits drafts with audit before/after and diffs revisions (by ID, then altId)', async () => {
    const key = await approved();
    const r2 = await createCatalogRevision(ctx(cm), key, {});
    expect(r2).toMatchObject({ number: 2, basedOn: 1, status: 'draft' });
    const { entries, error } = await auditOf(() =>
      editCatalogRevision(
        ctx(cm),
        key,
        2,
        [
          { op: 'update_control', id: 'A.8.24', statement: 'New cryptography rules.' },
          { op: 'remove_control', id: 'A.8.25.1' },
          { op: 'add_control', id: 'A.8.26', groupId: 'A.8', title: 'Application security' },
          { op: 'move_control', id: 'A.8.26', groupId: 'A.8', before: 'A.8.24' },
          { op: 'set_metadata', version: '2027' },
        ],
        r2.version,
      ),
    );
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'catalog.revision_edited',
      object_id: `CATALOG/${key}/r2`,
    });
    const after = entries[0]!.after as { changes: { summary: unknown } };
    expect(after.changes.summary).toEqual({ added: 1, removed: 1, changed: 1, renamed: 0 });
    const v = await getCatalogRevision(ctx(member), key, 2);
    expect(v.controls.map((x) => x.id)).toEqual(['A.8.26', 'A.8.24', 'A.8.25']);
    expect(v.metadata.version).toBe('2027');

    // Rename A.8.25 → A.8.27 keeping the alt identifier.
    await editCatalogRevision(
      ctx(cm),
      key,
      2,
      [
        { op: 'remove_control', id: 'A.8.25' },
        {
          op: 'add_control',
          id: 'A.8.27',
          groupId: 'A.8',
          title: 'Secure development life cycle',
          statement: 'Develop securely.',
          altId: 'uuid-25',
        },
      ],
      v.version,
    );
    const d = await diffCatalogRevisions(ctx(member), key, 1, 2);
    const byId = Object.fromEntries(d.controls.map((c) => [c.id, c]));
    expect(byId['A.8.24']).toMatchObject({ change: 'changed', fields: ['statement'] });
    expect(byId['A.8.24']!.before!.statement).toBe('Rules for cryptography.');
    expect(byId['A.8.27']).toMatchObject({
      change: 'renamed',
      previousId: 'A.8.25',
      fields: ['title'],
    });
    expect(byId['A.8.25.1']).toMatchObject({ change: 'removed' });
    expect(byId['A.8.26']).toMatchObject({ change: 'added' });
    // The approved revision is unchanged.
    expect((await getControl(ctx(member), key, 'A.8.24')).control.statement).toBe(
      'Rules for cryptography.',
    );
  });

  it('getControl returns source, group path, parents and children', async () => {
    const key = await approved();
    const c = await getControl(ctx(member), key, 'A.8.25.1');
    expect(c).toMatchObject({
      catalog: key,
      revision: 1,
      revisionStatus: 'approved',
      groups: [{ id: 'A.8', title: 'Technological controls' }],
      parents: [{ id: 'A.8.25' }],
      children: [],
    });
    expect((await getControl(ctx(member), key, 'A.8.25')).children).toEqual(['A.8.25.1']);
    await expectCode(getControl(ctx(member), key, 'a.8.24'), 'NOT_FOUND');
  });
});

describe('catalog approval (REQ-2.2, REQ-2.14)', () => {
  it('AC-2.14.2: in team mode the author may not approve; another compliance manager approves and supersedes', async () => {
    const key = await catalogInReview();
    const e = approveCatalogRevision(ctx(cm), key, 1, 2);
    await expect(e).rejects.toMatchObject({
      code: 'FORBIDDEN',
      hint: expect.stringContaining('another compliance manager'),
    });
    await expectCode(approveCatalogRevision(ctx(member), key, 1, 2), 'FORBIDDEN');
    const { entries } = await auditOf(() => approveCatalogRevision(ctx(cm2), key, 1, 2));
    expect(entries.map((x) => x.action)).toEqual(['catalog.revision_approved']);
    const r2 = await createCatalogRevision(ctx(cm2), key, {
      edits: [{ op: 'update_control', id: 'A.8.24', title: 'Cryptography' }],
    });
    await submitCatalogRevision(ctx(cm2), key, 2, r2.version);
    await approveCatalogRevision(ctx(cm), key, 2, r2.version + 1);
    const c = await getCatalog(ctx(member), key);
    expect(c.latestApproved).toBe(2);
    expect(c.revisions.map((r) => r.status)).toEqual(['superseded', 'approved']);
  });

  it('counts the required approvals of the workspace in team mode', async () => {
    await setWorkspace({ catalogRequiredApprovals: 2 });
    const cm3 = await makeUser('Cleo');
    await setWorkspaceRole(ctx(admin), cm3.userId, 'compliance_manager', true);
    const key = await catalogInReview();
    const { entries } = await auditOf(() => approveCatalogRevision(ctx(cm2), key, 1, 2));
    expect(entries.map((x) => x.action)).toEqual(['catalog.approval_added']);
    const v = await approveCatalogRevision(ctx(cm3), key, 1, 3);
    expect(v).toMatchObject({ status: 'approved', requiredApprovals: 2 });
    expect(v.approvals.map((a) => a.userId)).toEqual([cm2.userId, cm3.userId]);
  });

  it('AC-2.14.1: solo mode – the author approves with an override reason despite an open comment', async () => {
    await setWorkspace({ catalogApprovalMode: 'solo' });
    const key = await catalogInReview();
    const c = await addCatalogComment(ctx(cm2), key, 1, {
      anchor: { kind: 'control', key: 'A.8.24' },
      body: 'Is this complete?',
    });
    const blocked = approveCatalogRevision(ctx(cm), key, 1, 2);
    await expect(blocked).rejects.toMatchObject({
      code: 'APPROVAL_BLOCKED',
      details: {
        catalog: key,
        solo: true,
        openComments: [{ id: c.threadId, anchor: { kind: 'control', key: 'A.8.24' } }],
      },
    });
    await expectCode(
      approveCatalogRevision(ctx(cm), key, 1, 2, { override: { reason: '  ' } }),
      'VALIDATION_FAILED',
    );
    const { entries, error } = await auditOf(() =>
      approveCatalogRevision(ctx(cm), key, 1, 2, { override: { reason: 'Checked offline' } }),
    );
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.after).toMatchObject({
      status: 'approved',
      approvalMode: 'solo',
      override: { reason: 'Checked offline', openPoints: { openComments: [{ id: c.threadId }] } },
    });
    const v = await getCatalogRevision(ctx(member), key, 1);
    expect(v.approvals[0]).toMatchObject({ override: true, overrideReason: 'Checked offline' });
  });

  it('team mode: open comments block the approval; resolving unblocks it', async () => {
    const key = await catalogInReview();
    const c = await addCatalogComment(ctx(cm2), key, 1, {
      anchor: { kind: 'group', key: 'A.8' },
      body: 'Title?',
    });
    await expectCode(approveCatalogRevision(ctx(cm2), key, 1, 2), 'APPROVAL_BLOCKED');
    await expectCode(
      approveCatalogRevision(ctx(cm2), key, 1, 2, { override: { reason: 'x' } }),
      'VALIDATION_FAILED',
    );
    // The revision author resolves the thread (compliance managers act as maintainers).
    const t = await resolveCatalogThread(ctx(cm), key, c.threadId, true);
    expect(t.resolved).toBe(true);
    expect((await approveCatalogRevision(ctx(cm2), key, 1, 2)).status).toBe('approved');
  });
});

describe('agents (REQ-2.2, REQ-2.11, REQ-2.16)', () => {
  it('AC-2.2.1: an agent approving gets HUMAN_APPROVAL_REQUIRED with a hint to request a review', async () => {
    const key = await catalogInReview();
    const bot = await catalogAgent('propose', key);
    const e = approveCatalogRevision(ctx(bot), key, 1, 2);
    await expect(e).rejects.toMatchObject({
      code: 'HUMAN_APPROVAL_REQUIRED',
      hint: expect.stringContaining('request_review'),
    });
    await expect(approveCatalogRevision(ctx(bot), key, 1, 2)).rejects.toMatchObject({
      hint: expect.stringContaining('record_human_decision'),
    });
    await expectCode(rejectCatalogRevision(ctx(bot), key, 1, 2), 'HUMAN_APPROVAL_REQUIRED');
  });

  it('permission matrix: no scope, read and propose agents', async () => {
    const key = await approved();
    const other = await approved();
    const none = await catalogAgent(null, null);
    const reader = await catalogAgent('read', key);
    const proposer = await catalogAgent('propose', key);
    await expectCode(getCatalog(ctx(none), key), 'FORBIDDEN');
    expect(await listCatalogs(ctx(none))).toEqual([]);
    expect((await listCatalogs(ctx(reader))).map((c) => c.key)).toEqual([key]);
    expect((await getControl(ctx(reader), key, 'A.8.24')).control.title).toBe(
      'Use of cryptography',
    );
    await expectCode(getCatalog(ctx(reader), other), 'FORBIDDEN');
    const edits = [{ op: 'update_control' as const, id: 'A.8.24', title: 'Crypto' }];
    await expectCode(proposeCatalogChange(ctx(reader), key, { edits }), 'SCOPE_INSUFFICIENT');
    await expectCode(createCatalog(ctx(proposer), { key: catalogKey(), title: 'X' }), 'FORBIDDEN');
    await expectCode(createCatalogRevision(ctx(proposer), key, {}), 'VALIDATION_FAILED');
    await expectCode(
      addCatalogComment(ctx(reader), key, 1, { anchor: { kind: 'catalog' }, body: 'Hi' }),
      'SCOPE_INSUFFICIENT',
    );
    await expectCode(
      setAgentCatalogScope(ctx(member), reader.agentId, key, 'propose'),
      'FORBIDDEN',
    );
    // All-catalogs scope.
    const all = await catalogAgent('read', null);
    expect((await listCatalogs(ctx(all))).map((c) => c.key)).toEqual(
      expect.arrayContaining([key, other]),
    );
    const me = await getMe(ctx(all));
    expect(me.kind === 'agent' && me.catalogScopes).toEqual([{ catalog: null, scope: 'read' }]);
  });

  it('AC-2.16.1 / AC-2.11.1: a propose agent drafts a change; the audit names agent and token; only own drafts', async () => {
    const key = await approved();
    const bot = await catalogAgent('propose', key);
    const { entries, error } = await auditOf(() =>
      proposeCatalogChange(ctx(bot), key, {
        edits: [{ op: 'update_control', id: 'A.8.24', statement: 'Agent text.' }],
        note: 'Align with 2026 edition',
      }),
    );
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'catalog.revision_created',
      actor_kind: 'agent',
      actor_agent_id: bot.agentId,
      actor_token_id: bot.tokenId,
      object_id: `CATALOG/${key}/r2`,
    });
    const after = entries[0]!.after as { changes: { controls: unknown[] } };
    expect(after.changes.controls).toEqual([
      expect.objectContaining({
        id: 'A.8.24',
        before: expect.objectContaining({ statement: 'Rules for cryptography.' }),
        after: expect.objectContaining({ statement: 'Agent text.' }),
      }),
    ]);
    expect((await getControl(ctx(member), key, 'A.8.24')).control.statement).toBe(
      'Rules for cryptography.',
    );
    const r2 = await getCatalogRevision(ctx(bot), key, 2);
    expect(r2).toMatchObject({
      status: 'draft',
      authorKind: 'agent',
      note: 'Align with 2026 edition',
    });
    // The agent submits (request review) its own draft; edits of other drafts are refused.
    const sub = await submitCatalogRevision(ctx(bot), key, 2, r2.version);
    expect(sub.status).toBe('in_review');
    const r3 = await createCatalogRevision(ctx(cm), key, {});
    await expectCode(
      editCatalogRevision(ctx(bot), key, 3, [{ op: 'remove_control', id: 'A.8.24' }], r3.version),
      'FORBIDDEN',
    );
    const hist = await getCatalogHistory(ctx(cm), key);
    expect(hist.map((h) => h.action)).toEqual(
      expect.arrayContaining([
        'catalog.created',
        'catalog.revision_created',
        'catalog.revision_approved',
      ]),
    );
    await expectCode(getCatalogHistory(ctx(member), key), 'FORBIDDEN');
  });
});

describe('chat decisions for catalogs (REQ-2.15)', () => {
  it('AC-2.15.1: confirm mode – recorded approval stays pending until the compliance manager confirms', async () => {
    const key = await catalogInReview();
    const bot = await catalogAgent('propose', key);
    const d = await recordCatalogChatDecision(ctx(bot), {
      humanUserId: cm2.userId,
      action: 'catalog.approve',
      target: { catalog: key, revision: 1 },
      quote: 'Ja, gib den Katalog frei.',
    });
    expect(d).toMatchObject({ status: 'pending', project: null, targetLabel: `${key} revision 1` });
    expect((await getCatalogRevision(ctx(member), key, 1)).status).toBe('in_review');
    await expectCode(
      recordCatalogChatDecision(ctx(bot), {
        humanUserId: member.userId,
        action: 'catalog.approve',
        target: { catalog: key, revision: 1 },
        quote: 'ok',
      }),
      'FORBIDDEN',
    );
    expect((await listChatDecisions(ctx(cm2), { status: 'pending' })).map((x) => x.id)).toContain(
      d.id,
    );
    await expectCode(confirmChatDecision(ctx(cm), d.id), 'FORBIDDEN');
    const { entries } = await auditOf(() => confirmChatDecision(ctx(cm2), d.id));
    const approval = entries.find((e) => e.action === 'catalog.revision_approved')!;
    expect(approval).toMatchObject({ actor_user_id: cm2.userId, project_id: null });
    expect(approval.after).toMatchObject({
      via: 'chat',
      recordedBy: { agentId: bot.agentId, tokenId: bot.tokenId },
      quote: 'Ja, gib den Katalog frei.',
    });
    const v = await getCatalogRevision(ctx(member), key, 1);
    expect(v.status).toBe('approved');
    expect(v.approvals[0]!.viaChat).toMatchObject({ agentId: bot.agentId, mode: 'confirm' });
  });

  it('AC-2.15.2: delegation – with a mandate the approval applies at once with the human as approver', async () => {
    await setWorkspace({ catalogApprovalMode: 'solo', catalogChatDecisions: 'delegation' });
    const key = await catalogInReview();
    const bot = await catalogAgent('propose', key);
    const input = {
      humanUserId: cm.userId,
      action: 'catalog.approve' as const,
      target: { catalog: key, revision: 1 },
      quote: 'Freigeben, passt so.',
    };
    await expectCode(recordCatalogChatDecision(ctx(bot), input), 'FORBIDDEN');
    await expectCode(
      grantCatalogMandate(ctx(member), { agentId: bot.agentId, expiresInDays: 7 }),
      'FORBIDDEN',
    );
    const m = await grantCatalogMandate(ctx(cm), { agentId: bot.agentId, expiresInDays: 7 });
    expect(m).toMatchObject({ project: null, actions: ['catalog.approve'], status: 'active' });
    const { entries } = await auditOf(() => recordCatalogChatDecision(ctx(bot), input));
    const approval = entries.find((e) => e.action === 'catalog.revision_approved')!;
    expect(approval).toMatchObject({ actor_kind: 'human', actor_user_id: cm.userId });
    expect(approval.after).toMatchObject({
      via: 'chat',
      chatMode: 'delegation',
      decidedBy: { userId: cm.userId },
      recordedBy: { agentId: bot.agentId, tokenId: bot.tokenId },
      quote: 'Freigeben, passt so.',
    });
    const v = await getCatalogRevision(ctx(member), key, 1);
    expect(v.status).toBe('approved');
    expect(v.approvedBy).toEqual([cm.displayName]);
    await revokeCatalogMandate(ctx(cm), m.id);
  });
});

describe('search', () => {
  it('finds controls of approved revisions only', async () => {
    const word = `zyx${randomBytes(3).toString('hex')}`;
    const key = catalogKey();
    await createCatalog(ctx(cm), { key, title: 'Search' });
    await createCatalogRevision(ctx(cm), key, {
      document: {
        controls: [{ id: 'S-1', title: 'Searchable', statement: `About ${word} things` }],
      },
    });
    expect(await search(ctx(member), null, word)).toEqual([]);
    await submitCatalogRevision(ctx(cm), key, 1, 1);
    await approveCatalogRevision(ctx(cm2), key, 1, 2);
    const hits = await search(ctx(member), null, word);
    expect(hits).toEqual([
      expect.objectContaining({
        type: 'control',
        key: 'S-1',
        catalog: key,
        revision: 1,
        project: null,
      }),
    ]);
    const none = await catalogAgent(null, null);
    expect(await search(ctx(none), null, word)).toEqual([]);
  });
});
