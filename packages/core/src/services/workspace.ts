import type { Transaction } from 'kysely';
import type { z } from 'zod';
import type { Actor, HumanActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import { workspaceRoleSchema, workspaceSettingsSchema } from '../catalog-schemas.ts';
import { checkVersion, inTransaction, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  ApprovalMode,
  ChatDecisionsMode,
  Database,
  MfaRequired,
  WorkspaceRole,
  WorkspaceRow,
} from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { parseInput } from './input.ts';

/**
 * Workspace settings for catalogs and workspace roles (ADR-17, REQ-2.14, REQ-2.15). One
 * workspace per installation (ADR-10); the workspace now holds catalogs.
 */
export type WorkspaceSettingsView = {
  name: string;
  catalogApprovalMode: ApprovalMode;
  catalogRequiredApprovals: number;
  catalogChatDecisions: ChatDecisionsMode;
  /** Who must use a second factor (local accounts, REQ-1.33). */
  mfaRequired: MfaRequired;
  version: number;
};

export type WorkspaceRoleView = {
  userId: string;
  displayName: string;
  email: string | null;
  role: WorkspaceRole;
  grantedAt: string;
};

export type WorkspaceSettingsInput = z.input<typeof workspaceSettingsSchema>;

type Exec = Db | Transaction<Database>;

/** Workspace of the caller: the user's or the agent's. */
export async function workspaceIdOf(db: Exec, actor: Actor): Promise<string> {
  const row =
    actor.kind === 'human'
      ? await db
          .selectFrom('users')
          .select('workspace_id')
          .where('id', '=', actor.userId)
          .executeTakeFirst()
      : await db
          .selectFrom('agents')
          .select('workspace_id')
          .where('id', '=', actor.agentId)
          .executeTakeFirst();
  if (!row) throw new DomainError('UNAUTHENTICATED', 'Unknown caller.');
  return row.workspace_id;
}

export async function loadWorkspace(db: Exec, id: string, lock = false): Promise<WorkspaceRow> {
  return db
    .selectFrom('workspaces')
    .selectAll()
    .where('id', '=', id)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirstOrThrow();
}

/** Whether the user holds the workspace role compliance_manager (never implied by admin). */
export async function isComplianceManager(db: Exec, userId: string): Promise<boolean> {
  const row = await db
    .selectFrom('workspace_roles')
    .select('user_id')
    .where('user_id', '=', userId)
    .where('role', '=', 'compliance_manager')
    .executeTakeFirst();
  return row !== undefined;
}

/** Workspace roles of a user (for `GET /me`). */
export async function workspaceRolesOf(db: Exec, userId: string): Promise<WorkspaceRole[]> {
  const rows = await db
    .selectFrom('workspace_roles')
    .select('role')
    .where('user_id', '=', userId)
    .orderBy('role')
    .execute();
  return rows.map((r) => r.role);
}

/** Approvals needed for a catalog revision: always 1 in solo mode (ADR-20 at workspace level). */
export function effectiveCatalogRequiredApprovals(ws: WorkspaceRow): number {
  return ws.catalog_approval_mode === 'solo' ? 1 : ws.catalog_required_approvals;
}

function settingsView(ws: WorkspaceRow): WorkspaceSettingsView {
  return {
    name: ws.name,
    catalogApprovalMode: ws.catalog_approval_mode,
    catalogRequiredApprovals: ws.catalog_required_approvals,
    catalogChatDecisions: ws.catalog_chat_decisions,
    mfaRequired: ws.mfa_required,
    version: ws.version,
  };
}

function requireWorkspaceAdmin(ctx: ServiceContext, what: string): HumanActor {
  const a = ctx.actor;
  if (a.kind !== 'human') {
    throw new DomainError('FORBIDDEN', `Agents cannot ${what}.`, {
      hint: 'Workspace settings and roles are managed by workspace admins.',
    });
  }
  if (!a.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', `Only workspace admins can ${what}.`, {
      hint: 'Ask a workspace admin.',
    });
  }
  return a;
}

export async function getWorkspaceSettings(ctx: ServiceContext): Promise<WorkspaceSettingsView> {
  const id = await workspaceIdOf(ctx.db, ctx.actor);
  return settingsView(await loadWorkspace(ctx.db, id));
}

/**
 * Workspace admins change the catalog approval settings and the second-factor requirement
 * (audited `workspace.settings_updated`).
 */
export async function updateWorkspaceSettings(
  ctx: ServiceContext,
  input: WorkspaceSettingsInput,
  expectedVersion: number | undefined,
): Promise<WorkspaceSettingsView> {
  requireWorkspaceAdmin(ctx, 'change workspace settings');
  const data = parseInput(workspaceSettingsSchema, input);
  return inTransaction(ctx.db, async (trx) => {
    const before = await loadWorkspace(trx, await workspaceIdOf(trx, ctx.actor), true);
    checkVersion(before.version, expectedVersion, 'Workspace settings');
    const mode = data.catalogApprovalMode ?? before.catalog_approval_mode;
    const chat = data.catalogChatDecisions ?? before.catalog_chat_decisions;
    if (chat === 'delegation' && mode !== 'solo') {
      const direct = data.catalogChatDecisions === 'delegation';
      throw new DomainError(
        'VALIDATION_FAILED',
        direct
          ? 'catalogChatDecisions: delegation is only allowed in catalog solo mode.'
          : 'catalogApprovalMode: catalog chat decisions by delegation need solo mode.',
        {
          hint: direct
            ? 'Set catalogApprovalMode "solo" in the same change, or use catalogChatDecisions "confirm".'
            : 'Set catalogChatDecisions to "confirm" or "off" in the same change.',
          details: {
            issues: [
              {
                path: direct ? 'catalogChatDecisions' : 'catalogApprovalMode',
                message: 'delegation requires solo mode',
              },
            ],
          },
        },
      );
    }
    const after = await trx
      .updateTable('workspaces')
      .set({
        ...(data.catalogApprovalMode !== undefined && {
          catalog_approval_mode: data.catalogApprovalMode,
        }),
        ...(data.catalogRequiredApprovals !== undefined && {
          catalog_required_approvals: data.catalogRequiredApprovals,
        }),
        ...(data.catalogChatDecisions !== undefined && {
          catalog_chat_decisions: data.catalogChatDecisions,
        }),
        ...(data.mfaRequired !== undefined && { mfa_required: data.mfaRequired }),
        version: before.version + 1,
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'workspace.settings_updated',
      objectType: 'workspace',
      objectId: 'workspace',
      before: settingsView(before),
      after: settingsView(after),
      requestId: ctx.requestId,
    });
    return settingsView(after);
  });
}

/** Holders of workspace roles; visible to every human of the workspace. */
export async function listWorkspaceRoles(ctx: ServiceContext): Promise<WorkspaceRoleView[]> {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents cannot list workspace roles.');
  }
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  const rows = await ctx.db
    .selectFrom('workspace_roles as r')
    .innerJoin('users as u', 'u.id', 'r.user_id')
    .select(['r.user_id', 'r.role', 'r.granted_at', 'u.display_name', 'u.email'])
    .where('r.workspace_id', '=', ws)
    .orderBy('u.display_name')
    .orderBy('r.user_id')
    .execute();
  return rows.map((r) => ({
    userId: r.user_id,
    displayName: r.display_name,
    email: r.email,
    role: r.role,
    grantedAt: r.granted_at.toISOString(),
  }));
}

/**
 * Grants (`granted: true`) or revokes a workspace role; workspace admins only. Audited as
 * `workspace.role_granted` / `workspace.role_revoked`; no-op without entry when unchanged.
 */
export async function setWorkspaceRole(
  ctx: ServiceContext,
  userId: string,
  role: WorkspaceRole,
  granted: boolean,
): Promise<{ userId: string; role: WorkspaceRole; granted: boolean }> {
  const admin = requireWorkspaceAdmin(ctx, 'change workspace roles');
  parseInput(workspaceRoleSchema, role);
  return inTransaction(ctx.db, async (trx) => {
    const ws = await workspaceIdOf(trx, admin);
    const user = /^[0-9a-f-]{36}$/i.test(userId)
      ? await trx
          .selectFrom('users')
          .select(['id', 'display_name'])
          .where('id', '=', userId)
          .where('workspace_id', '=', ws)
          .executeTakeFirst()
      : undefined;
    if (!user) throw new DomainError('NOT_FOUND', `User ${userId} not found`);
    const current = await isComplianceManager(trx, user.id);
    if (current === granted) return { userId: user.id, role, granted };
    if (granted) {
      await trx
        .insertInto('workspace_roles')
        .values({ workspace_id: ws, user_id: user.id, role, granted_by: admin.userId })
        .execute();
    } else {
      await trx
        .deleteFrom('workspace_roles')
        .where('user_id', '=', user.id)
        .where('role', '=', role)
        .execute();
    }
    const snapshot = { userId: user.id, displayName: user.display_name, role };
    await appendAudit(trx, admin, {
      projectId: null,
      action: granted ? 'workspace.role_granted' : 'workspace.role_revoked',
      objectType: 'workspace_role',
      objectId: `workspace/roles/${user.id}/${role}`,
      before: granted ? null : snapshot,
      after: granted ? snapshot : null,
      requestId: ctx.requestId,
    });
    return { userId: user.id, role, granted };
  });
}
