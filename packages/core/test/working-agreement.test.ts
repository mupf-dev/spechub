import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { getContextBundle } from '../src/services/context-bundle.ts';
import { getProject, updateProject } from '../src/services/projects.ts';
import { getReview, requestReview } from '../src/services/reviews.ts';
import { approveRevision, createDraft, createSpec, submitRevision } from '../src/services/specs.ts';
import {
  DEFAULT_WORKING_AGREEMENT,
  getProjectWorkingAgreement,
  getWorkingAgreement,
  getWorkspaceWorkingAgreement,
  listWorkingAgreementVersions,
  saveWorkingAgreement,
  seedDefaultWorkingAgreement,
  workingAgreementSection,
  workingAgreementShortForm,
  type WorkingAgreementView,
} from '../src/services/working-agreement.ts';
import {
  auditOf,
  ctx,
  db,
  expectCode,
  makeScopedAgent,
  makeTeam,
  makeUser,
  type Team,
} from './helpers.ts';

let t: Team;
beforeEach(async () => {
  t = await makeTeam();
});

const OWN = '# Arbeitsweise SHOP\n\n- Rule one\n- Rule two\n  continued\n  - nested detail\n';

describe('working agreement (REQ-1.32)', () => {
  it('the workspace default is seeded once and never overwritten', async () => {
    const ws = await getWorkspaceWorkingAgreement(ctx(t.contributor));
    expect(ws.source).toBe('workspace');
    expect(ws.version).toBeGreaterThanOrEqual(1);
    const history = await listWorkingAgreementVersions(ctx(t.contributor), null);
    const first = history.at(-1)!;
    expect(first).toMatchObject({ version: 1, authorKind: 'system', author: 'SpecHub' });
    expect(first.text).toBe(DEFAULT_WORKING_AGREEMENT);
    for (const tool of ['propose_spec_change', 'record_human_decision', 'add_task_evidence'])
      expect(DEFAULT_WORKING_AGREEMENT).toContain(tool);
    expect(await seedDefaultWorkingAgreement(db)).toBe(0);
    expect((await getWorkspaceWorkingAgreement(ctx(t.contributor))).version).toBe(ws.version);
  });

  it('a project falls back to the default, then gets its own versioned agreement', async () => {
    const before = await getProjectWorkingAgreement(ctx(t.reader), t.key);
    expect(before).toMatchObject({ project: t.key, source: 'workspace', version: 0, ownText: '' });
    expect(before.canEdit).toBe(false);
    expect((await getProjectWorkingAgreement(ctx(t.maintainer), t.key)).canEdit).toBe(true);

    const { entries, error } = await auditOf(() =>
      saveWorkingAgreement(ctx(t.maintainer), t.key, { text: OWN, note: 'first' }, 0),
    );
    expect(error).toBeUndefined();
    expect(entries.map((e) => e.action)).toEqual(['working_agreement.updated']);
    expect(entries[0]).toMatchObject({
      object_type: 'working_agreement',
      object_id: `${t.key}/working-agreement`,
      actor_user_id: t.maintainer.userId,
    });
    const v1 = await getProjectWorkingAgreement(ctx(t.reader), t.key);
    expect(v1).toMatchObject({ source: 'project', version: 1, text: OWN, note: 'first' });
    expect(v1.updatedBy).toBe(t.maintainer.displayName);

    // Optimistic locking: the version is required and must be current.
    await expectCode(
      saveWorkingAgreement(ctx(t.admin), t.key, { text: 'x' }, undefined),
      'PRECONDITION_REQUIRED',
    );
    await expectCode(
      saveWorkingAgreement(ctx(t.admin), t.key, { text: 'x' }, 0),
      'VERSION_MISMATCH',
    );
    await saveWorkingAgreement(ctx(t.admin), t.key, { text: `${OWN}- Rule three\n` }, 1);
    const versions = await listWorkingAgreementVersions(ctx(t.reader), t.key);
    expect(versions.map((v) => [v.version, v.author, v.note])).toEqual([
      [2, t.admin.displayName, ''],
      [1, t.maintainer.displayName, 'first'],
    ]);

    // Empty text removes the project's own agreement: the default applies again.
    const reset = await saveWorkingAgreement(ctx(t.maintainer), t.key, { text: '  ' }, 2);
    expect(reset).toMatchObject({ source: 'workspace', version: 3 });
    expect(reset.text).toBe((await getWorkspaceWorkingAgreement(ctx(t.reader))).text);
  });

  it('only maintainers+ edit a project agreement; agents never edit, but read', async () => {
    await expectCode(
      saveWorkingAgreement(ctx(t.contributor), t.key, { text: 'x' }, 0),
      'FORBIDDEN',
    );
    await expectCode(saveWorkingAgreement(ctx(t.outsider), t.key, { text: 'x' }, 0), 'NOT_FOUND');
    const agent = await makeScopedAgent(t.key, 'propose');
    for (const key of [t.key, null]) {
      const { entries, error } = await auditOf(() =>
        saveWorkingAgreement(ctx(agent), key, { text: 'agent rules' }, 0),
      );
      expect(error).toMatchObject({
        code: 'FORBIDDEN',
        hint: expect.stringContaining('ask_question'),
      });
      expect(entries).toEqual([]);
    }
    expect(await listWorkingAgreementVersions(ctx(agent), t.key)).toEqual([]);
    const reader = await makeScopedAgent(t.key, 'read', 'reader-bot');
    expect((await getWorkingAgreement(ctx(reader), t.key)).canEdit).toBe(false);
    expect((await getWorkingAgreement(ctx(reader))).project).toBeNull();
  });

  it('only workspace admins edit the default; it cannot be emptied', async () => {
    await expectCode(saveWorkingAgreement(ctx(t.admin), null, { text: 'x' }, 1), 'FORBIDDEN');
    const wsAdmin = await makeUser('Wanda', { workspaceAdmin: true });
    const cur = await getWorkspaceWorkingAgreement(ctx(wsAdmin));
    expect(cur.canEdit).toBe(true);
    await expectCode(
      saveWorkingAgreement(ctx(wsAdmin), null, { text: ' ' }, cur.version),
      'VALIDATION_FAILED',
    );
    const { entries } = await auditOf(() =>
      saveWorkingAgreement(
        ctx(wsAdmin),
        null,
        { text: cur.text, note: 'unchanged text' },
        cur.version,
      ),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'working_agreement.updated',
      project_id: null,
      object_id: 'workspace/working-agreement',
    });
    expect((await getWorkspaceWorkingAgreement(ctx(t.reader))).version).toBe(cur.version + 1);
  });

  it('the context bundle carries the agreement in short form right after the header', async () => {
    await saveWorkingAgreement(ctx(t.maintainer), t.key, { text: OWN }, 0);
    await createSpec(ctx(t.contributor), t.key, {
      title: 'Payments',
      content: { requirements: [{ priority: 'must', text: 'Pay by card.', criteria: [] }] },
    });
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
    await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
    const agent = await makeScopedAgent(t.key, 'read');
    const { markdown } = await getContextBundle(ctx(agent), t.key, { spec: 'SPEC-1' });
    const headings = markdown.split('\n').filter((l) => l.startsWith('## '));
    expect(headings.slice(0, 2)).toEqual(['## Working agreement', '## Requirements']);
    expect(markdown).toContain('- Rule one\n- Rule two continued\n');
    expect(markdown).not.toContain('nested detail');
    expect(markdown).not.toContain('# Arbeitsweise SHOP');
    expect(markdown).toContain(`project ${t.key}, version 1`);
  });
});

describe('working agreement short form (golden file)', () => {
  const view = (over: Partial<WorkingAgreementView>): WorkingAgreementView => ({
    project: 'SHOP',
    source: 'project',
    text: '',
    effectiveVersion: 4,
    updatedAt: '2026-12-15T10:00:00.000Z',
    updatedBy: 'Maria',
    note: '',
    version: 4,
    ownText: '',
    canEdit: false,
    ...over,
  });

  it('renders list items, a paragraph fallback, clipping and none', () => {
    const many = Array.from({ length: 17 }, (_, i) => `${i + 1}. Item ${i + 1}`).join('\n');
    const lines = [
      ...workingAgreementSection(view({ text: OWN }), 'SHOP'),
      ...workingAgreementSection(
        view({
          source: 'workspace',
          text: '# Title\n\nJust a paragraph\nover two lines.\n\nMore.',
        }),
        'SHOP',
      ),
      ...workingAgreementSection(view({ text: many }), 'SHOP'),
      ...workingAgreementSection(view({ text: `- ${'x'.repeat(400)}` }), 'SHOP'),
      ...workingAgreementSection(view({ source: 'none', text: '' }), 'SHOP'),
    ];
    const golden = readFileSync(
      new URL('./fixtures/context-working-agreement.golden.md', import.meta.url),
      'utf8',
    );
    expect(`${lines.join('\n').trimEnd()}\n`).toBe(golden);
  });

  it('short form of the default agreement lists its seven rules', () => {
    const items = workingAgreementShortForm(DEFAULT_WORKING_AGREEMENT);
    expect(items).toHaveLength(7);
    expect(items.every((i) => i.startsWith('- **'))).toBe(true);
  });
});

describe('default reviewers (REQ-1.32)', () => {
  const draft = async () => {
    await createSpec(ctx(t.contributor), t.key, {
      title: 'Payments',
      content: { requirements: [{ priority: 'must', text: 'Pay by card.', criteria: [] }] },
    });
  };

  it('are contributor+ members, set by project admins', async () => {
    await expectCode(
      updateProject(ctx(t.admin), t.key, { defaultReviewers: [t.reader.userId] }, 1),
      'VALIDATION_FAILED',
    );
    await expectCode(
      updateProject(ctx(t.admin), t.key, { defaultReviewers: [t.outsider.userId] }, 1),
      'VALIDATION_FAILED',
    );
    await expectCode(
      updateProject(ctx(t.maintainer), t.key, { defaultReviewers: [t.maintainer.userId] }, 1),
      'FORBIDDEN',
    );
    const p = await updateProject(
      ctx(t.admin),
      t.key,
      { defaultReviewers: [t.maintainer.userId, t.maintainer.userId, t.maintainer2.userId] },
      1,
    );
    expect(p.defaultReviewers).toEqual([t.maintainer.userId, t.maintainer2.userId]);
    expect((await getProject(ctx(t.reader), t.key)).defaultReviewers).toEqual(p.defaultReviewers);
  });

  it('are requested when an agent submits without reviewers', async () => {
    await updateProject(ctx(t.admin), t.key, { defaultReviewers: [t.maintainer.userId] }, 1);
    const agent = await makeScopedAgent(t.key, 'propose');
    await draft();
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
    await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
    const d = await createDraft(ctx(agent), t.key, 'SPEC-1');
    const { entries } = await auditOf(() =>
      submitRevision(ctx(agent), t.key, 'SPEC-1', d.revision.number, d.revision.version),
    );
    const review = await getReview(ctx(t.reader), t.key, 'SPEC-1', d.revision.number);
    expect(review?.open).toBe(true);
    expect(review?.reviewers.map((r) => r.userId)).toEqual([t.maintainer.userId]);
    const submitted = entries.find((e) => e.action === 'spec.revision_submitted')!;
    expect(submitted.after).toMatchObject({ review: { defaultReviewers: true } });
  });

  it('are requested by request_review without reviewers; named reviewers win', async () => {
    await draft();
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
    // No defaults yet: a reviewer must be named.
    await expectCode(
      requestReview(ctx(t.contributor), t.key, 'SPEC-1', 1, []),
      'VALIDATION_FAILED',
    );
    await updateProject(
      ctx(t.admin),
      t.key,
      { defaultReviewers: [t.contributor.userId, t.maintainer.userId] },
      1,
    );
    // The author (contributor) may not approve, so they are skipped as default reviewer.
    const r = await requestReview(ctx(t.contributor), t.key, 'SPEC-1', 1, []);
    expect(r.reviewers.map((x) => x.userId)).toEqual([t.maintainer.userId]);
    const named = await requestReview(ctx(t.contributor), t.key, 'SPEC-1', 1, [
      t.maintainer2.userId,
    ]);
    expect(named.reviewers.map((x) => x.userId)).toEqual([t.maintainer2.userId]);
  });

  it('members who lost eligibility are skipped', async () => {
    await updateProject(ctx(t.admin), t.key, { defaultReviewers: [t.maintainer.userId] }, 1);
    const { setMember } = await import('../src/services/projects.ts');
    await setMember(ctx(t.admin), t.key, t.maintainer.userId, 'reader');
    await draft();
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
    expect(await getReview(ctx(t.reader), t.key, 'SPEC-1', 1)).toBeNull();
  });
});
