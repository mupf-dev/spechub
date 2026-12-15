import type { Transaction } from 'kysely';
import type { z } from 'zod';
import type { ProjectRole } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import { checkVersion, membershipOf, projectFor, type ServiceContext } from '../context.ts';
import type {
  ApprovalMode,
  ChatDecisionsMode,
  Database,
  DeviationApproval,
  ProjectRow,
} from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { createProjectSchema, roleSchema, updateProjectSchema } from '../schemas.ts';
import { isUniqueViolation, parseInput } from './input.ts';

export type ProjectView = {
  key: string;
  name: string;
  description: string;
  requiredApprovals: number;
  authorMayApprove: boolean;
  /** `solo`: one approval suffices and the author may approve (REQ-1.28, ADR-20). */
  approvalMode: ApprovalMode;
  /**
   * Decisions a human takes in a chat with an agent (REQ-1.29, ADR-21): `off`, `confirm`
   * (recorded as pending, the human confirms) or `delegation` (solo mode only, with mandate).
   */
  chatDecisions: ChatDecisionsMode;
  /** Who approves compliance deviations (ADR-23). */
  deviationApproval: DeviationApproval;
  /** Days before a deviation deadline when `compliance.deviation_due` is emitted. */
  deviationReminderDays: number;
  /**
   * User ids of human members added as reviewers when a review is requested without reviewers
   * (REQ-1.32).
   */
  defaultReviewers: string[];
  version: number;
  createdAt: string;
  myRole: ProjectRole | null;
};

export type MemberView = {
  userId: string;
  displayName: string;
  email: string | null;
  role: ProjectRole;
};

function toView(p: ProjectRow, myRole: ProjectRole | null): ProjectView {
  return {
    key: p.key,
    name: p.name,
    description: p.description,
    requiredApprovals: p.required_approvals,
    authorMayApprove: p.author_may_approve,
    approvalMode: p.approval_mode,
    chatDecisions: p.chat_decisions,
    deviationApproval: p.deviation_approval,
    deviationReminderDays: p.deviation_reminder_days,
    defaultReviewers: p.default_reviewers,
    version: p.version,
    createdAt: p.created_at.toISOString(),
    myRole,
  };
}

/** Audit snapshot of a project (independent of the reader). */
function snapshot(p: ProjectRow) {
  const { myRole: _ignored, ...rest } = toView(p, null);
  return rest;
}

async function workspaceOf(ctx: ServiceContext): Promise<string> {
  if (ctx.actor.kind !== 'human') throw new DomainError('FORBIDDEN', 'Agents cannot do this.');
  const u = await ctx.db
    .selectFrom('users')
    .select('workspace_id')
    .where('id', '=', ctx.actor.userId)
    .executeTakeFirst();
  if (!u) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
  return u.workspace_id;
}

/** Any human may create a project and becomes its admin. Agents cannot. */
export async function createProject(
  ctx: ServiceContext,
  input: z.input<typeof createProjectSchema>,
): Promise<ProjectView> {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents cannot create projects.', {
      hint: 'Ask a human to create the project.',
    });
  }
  const actor = ctx.actor;
  const data = parseInput(createProjectSchema, input);
  const workspaceId = await workspaceOf(ctx);
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const taken = await trx
        .selectFrom('projects')
        .select('id')
        .where('workspace_id', '=', workspaceId)
        .where('key', '=', data.key)
        .executeTakeFirst();
      if (taken)
        throw validation(`Project key ${data.key} is already taken.`, {
          field: 'key',
          key: data.key,
        });
      const p = await trx
        .insertInto('projects')
        .values({
          workspace_id: workspaceId,
          key: data.key,
          name: data.name,
          description: data.description,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('project_members')
        .values({ project_id: p.id, user_id: actor.userId, role: 'admin' })
        .execute();
      await trx
        .insertInto('project_counters')
        .values({ project_id: p.id, kind: 'spec', value: 0 })
        .execute();
      await appendAudit(trx, actor, {
        projectId: p.id,
        action: 'project.created',
        objectType: 'project',
        objectId: p.key,
        after: { ...snapshot(p), admin: actor.userId },
        requestId: ctx.requestId,
      });
      return toView(p, 'admin');
    });
  } catch (e) {
    if (isUniqueViolation(e))
      throw validation(`Project key ${data.key} is already taken.`, {
        field: 'key',
        key: data.key,
      });
    throw e;
  }
}

/** Projects the caller can read; workspace admins see all projects of the workspace. */
export async function listProjects(ctx: ServiceContext): Promise<ProjectView[]> {
  const actor = ctx.actor;
  if (actor.kind === 'human') {
    const workspaceId = await workspaceOf(ctx);
    const rows = await ctx.db
      .selectFrom('projects')
      .leftJoin('project_members as m', (j) =>
        j.onRef('m.project_id', '=', 'projects.id').on('m.user_id', '=', actor.userId),
      )
      .selectAll('projects')
      .select('m.role as my_role')
      .where('projects.workspace_id', '=', workspaceId)
      .$if(!actor.isWorkspaceAdmin, (q) => q.where('m.role', 'is not', null))
      .orderBy('projects.key')
      .execute();
    return rows.map(({ my_role, ...p }) => toView(p, (my_role ?? null) as ProjectRole | null));
  }
  const rows = await ctx.db.selectFrom('projects').selectAll().orderBy('key').execute();
  const out: ProjectView[] = [];
  for (const p of rows) {
    const m = await membershipOf(ctx.db, actor, p.id);
    if (m.agentScope) out.push(toView(p, null));
  }
  return out;
}

async function myRole(ctx: ServiceContext, projectId: string): Promise<ProjectRole | null> {
  const m = await membershipOf(ctx.db, ctx.actor, projectId);
  return m.role ?? null;
}

export async function getProject(ctx: ServiceContext, key: string): Promise<ProjectView> {
  const p = await projectFor(ctx, key, 'project.read');
  return toView(p, await myRole(ctx, p.id));
}

export async function updateProject(
  ctx: ServiceContext,
  key: string,
  input: z.input<typeof updateProjectSchema>,
  expectedVersion: number | undefined,
): Promise<ProjectView> {
  const data = parseInput(updateProjectSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const found = await projectFor(tctx, key, 'project.admin');
    const before = await trx
      .selectFrom('projects')
      .selectAll()
      .where('id', '=', found.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    checkVersion(before.version, expectedVersion, `Project ${key}`);
    const nextMode = data.approvalMode ?? before.approval_mode;
    const nextChat = data.chatDecisions ?? before.chat_decisions;
    if (nextChat === 'delegation' && nextMode !== 'solo') {
      throw new DomainError(
        'VALIDATION_FAILED',
        data.chatDecisions === 'delegation'
          ? 'chatDecisions: delegation is only allowed in solo mode.'
          : 'approvalMode: the project uses chat decisions by delegation, which needs solo mode.',
        {
          hint:
            data.chatDecisions === 'delegation'
              ? 'Switch the project to solo mode (approvalMode: "solo") in the same change, or use chatDecisions "confirm".'
              : 'Set chatDecisions to "confirm" or "off" in the same change.',
          details: {
            issues: [
              {
                path: data.chatDecisions === 'delegation' ? 'chatDecisions' : 'approvalMode',
                message: 'delegation requires solo mode',
              },
            ],
          },
        },
      );
    }
    const defaultReviewers =
      data.defaultReviewers === undefined
        ? undefined
        : await validDefaultReviewers(trx, before.id, key, data.defaultReviewers);
    const after = await trx
      .updateTable('projects')
      .set({
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.requiredApprovals !== undefined && { required_approvals: data.requiredApprovals }),
        ...(data.authorMayApprove !== undefined && { author_may_approve: data.authorMayApprove }),
        ...(data.approvalMode !== undefined && { approval_mode: data.approvalMode }),
        ...(data.chatDecisions !== undefined && { chat_decisions: data.chatDecisions }),
        ...(data.deviationApproval !== undefined && {
          deviation_approval: data.deviationApproval,
        }),
        ...(data.deviationReminderDays !== undefined && {
          deviation_reminder_days: data.deviationReminderDays,
        }),
        ...(defaultReviewers !== undefined && { default_reviewers: defaultReviewers }),
        version: before.version + 1,
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendAudit(trx, ctx.actor, {
      projectId: before.id,
      action: 'project.updated',
      objectType: 'project',
      objectId: key,
      before: snapshot(before),
      after: snapshot(after),
      requestId: ctx.requestId,
    });
    return toView(after, await myRole(tctx, after.id));
  });
}

/** Default reviewers must be human members with role contributor or higher (REQ-1.32). */
async function validDefaultReviewers(
  trx: Transaction<Database>,
  projectId: string,
  key: string,
  ids: string[],
): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await trx
    .selectFrom('project_members')
    .select(['user_id', 'role'])
    .where('project_id', '=', projectId)
    .where('user_id', 'in', unique)
    .execute();
  const ok = new Set(rows.filter((r) => r.role !== 'reader').map((r) => r.user_id));
  const bad = unique.find((id) => !ok.has(id));
  if (bad) {
    throw validation(
      `defaultReviewers: ${bad} is not a member of project ${key} with role contributor or higher.`,
      { issues: [{ path: 'defaultReviewers', message: `${bad}: not a contributor+ member` }] },
    );
  }
  return unique;
}

export async function listMembers(ctx: ServiceContext, key: string): Promise<MemberView[]> {
  const p = await projectFor(ctx, key, 'project.read');
  const rows = await ctx.db
    .selectFrom('project_members as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['m.user_id', 'm.role', 'u.display_name', 'u.email'])
    .where('m.project_id', '=', p.id)
    .orderBy('u.display_name')
    .orderBy('u.id')
    .execute();
  return rows.map((r) => ({
    userId: r.user_id,
    displayName: r.display_name,
    email: r.email,
    role: r.role,
  }));
}

/** Adds, changes or (role null) removes a member. The last admin cannot be removed or demoted. */
export async function setMember(
  ctx: ServiceContext,
  key: string,
  userId: string,
  role: ProjectRole | null,
): Promise<void> {
  const newRole = role === null ? null : parseInput(roleSchema, role);
  await ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const found = await projectFor(tctx, key, 'project.admin');
    // Serialise membership changes per project so the last-admin check cannot race.
    const p = await trx
      .selectFrom('projects')
      .selectAll()
      .where('id', '=', found.id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const user = /^[0-9a-f-]{36}$/i.test(userId)
      ? await trx
          .selectFrom('users')
          .select(['id', 'workspace_id'])
          .where('id', '=', userId)
          .executeTakeFirst()
      : undefined;
    if (!user || user.workspace_id !== p.workspace_id)
      throw new DomainError('NOT_FOUND', `User ${userId} not found`);
    const current = await trx
      .selectFrom('project_members')
      .select('role')
      .where('project_id', '=', p.id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    const oldRole = current?.role ?? null;
    if (oldRole === newRole) return writeAudit();
    if (oldRole === 'admin' && newRole !== 'admin') {
      const admins = await trx
        .selectFrom('project_members')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('project_id', '=', p.id)
        .where('role', '=', 'admin')
        .executeTakeFirstOrThrow();
      if (Number(admins.n) <= 1) {
        throw new DomainError(
          'CONFLICT',
          'The last admin of a project cannot be removed or demoted.',
          {
            hint: 'Make another member admin first.',
          },
        );
      }
    }
    if (newRole === null) {
      await trx
        .deleteFrom('project_members')
        .where('project_id', '=', p.id)
        .where('user_id', '=', userId)
        .execute();
    } else {
      await trx
        .insertInto('project_members')
        .values({ project_id: p.id, user_id: userId, role: newRole })
        .onConflict((oc) => oc.columns(['project_id', 'user_id']).doUpdateSet({ role: newRole }))
        .execute();
    }
    return writeAudit();

    async function writeAudit() {
      await appendAudit(trx, ctx.actor, {
        projectId: p.id,
        action: 'project.member_set',
        objectType: 'project_member',
        objectId: `${key}/${userId}`,
        before: { userId, role: oldRole },
        after: { userId, role: newRole },
        requestId: ctx.requestId,
      });
    }
  });
}
