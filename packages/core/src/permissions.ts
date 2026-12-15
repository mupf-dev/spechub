import type { Actor, ProjectRole } from './actor.ts';
import { DomainError } from './errors.ts';

/**
 * Permission matrix (ADR-8). The single place that decides who may do what in a project.
 * Agent scopes are resolved by the caller into `agentScope`.
 */
export type Permission =
  | 'project.read'
  | 'project.admin'
  | 'spec.create'
  | 'spec.edit_draft'
  | 'spec.submit'
  | 'spec.approve'
  | 'spec.archive'
  | 'spec.import'
  | 'decision.propose'
  | 'decision.edit'
  | 'decision.decide'
  | 'decision.relink'
  | 'decision.import'
  | 'external_ref.add'
  | 'external_ref.remove'
  | 'review.request'
  | 'comment.create'
  | 'comment.moderate'
  | 'question.ask'
  | 'question.answer'
  | 'question.reopen'
  | 'audit.read'
  | 'plan.edit'
  | 'task.edit'
  | 'task.work'
  | 'task.delete'
  | 'task.force'
  | 'chat_decision.record'
  | 'mandate.grant'
  | 'compliance.manage'
  | 'compliance.propose'
  | 'deviation.approve'
  | 'working_agreement.edit';

const roleRank: Record<ProjectRole, number> = {
  reader: 0,
  contributor: 1,
  maintainer: 2,
  admin: 3,
};

const minimumRole: Record<Permission, ProjectRole> = {
  'project.read': 'reader',
  'project.admin': 'admin',
  'spec.create': 'contributor',
  'spec.edit_draft': 'contributor',
  'spec.submit': 'contributor',
  'spec.approve': 'maintainer',
  'spec.archive': 'maintainer',
  'spec.import': 'maintainer',
  'decision.propose': 'contributor',
  'decision.edit': 'contributor',
  'decision.decide': 'maintainer',
  'decision.relink': 'maintainer',
  'decision.import': 'maintainer',
  'external_ref.add': 'contributor',
  'external_ref.remove': 'maintainer',
  'review.request': 'contributor',
  'comment.create': 'contributor',
  'comment.moderate': 'maintainer',
  'question.ask': 'contributor',
  'question.answer': 'contributor',
  'question.reopen': 'maintainer',
  'audit.read': 'maintainer',
  // Phase 4: plans and tasks. `task.edit` = create tasks and change content/links/assignee;
  // `task.work` = claim, status (not done for agents), notes, evidence, rebase own tasks.
  'plan.edit': 'contributor',
  'task.edit': 'contributor',
  'task.work': 'contributor',
  'task.delete': 'maintainer',
  'task.force': 'maintainer',
  // Chat decisions (REQ-1.29, ADR-21): recording is agent-only (humans decide directly); a
  // mandate can be granted by any member who could perform at least one delegable action.
  'chat_decision.record': 'admin',
  'mandate.grant': 'contributor',
  // Phase 7 (SPEC-2): subscriptions and applicability decisions are maintainer+ (humans);
  // contributors and `propose` agents propose mappings. Who approves a deviation depends on the
  // project setting `deviationApproval` (ADR-23); `deviation.approve` is the maintainer rule.
  'compliance.manage': 'maintainer',
  'compliance.propose': 'contributor',
  'deviation.approve': 'maintainer',
  // Working agreement (REQ-1.32): humans with role maintainer+; agents read it but never edit.
  'working_agreement.edit': 'maintainer',
};

/** Permissions only agents have; humans act directly instead (ADR-21). */
const agentOnlyHint: Partial<Record<Permission, string>> = {
  'chat_decision.record':
    'Humans decide directly in SpecHub (approve, accept, resolve, answer); chat decisions are recorded by agents.',
};

/** Hint for agents that try to change a working agreement (REQ-1.32). */
export const WORKING_AGREEMENT_AGENT_HINT =
  'The working agreement is maintained by humans (project maintainers; the workspace default by workspace admins). Suggest a change with ask_question (REST: POST /api/v1/projects/{key}/questions) instead.';

/** What an agent with scope `propose` may do. `read` agents may only read. Never approvals. */
const proposeAgentPermissions = new Set<Permission>([
  'project.read',
  'spec.create',
  'spec.edit_draft',
  'spec.submit',
  'decision.propose',
  'decision.edit',
  'external_ref.add',
  'review.request',
  'comment.create',
  'question.ask',
  'task.work',
  'chat_decision.record',
  'compliance.propose',
]);

/**
 * Plan/task permissions a `propose` agent lacks by design (ADR-8): FORBIDDEN with a hint
 * instead of SCOPE_INSUFFICIENT, because no token scope grants them.
 */
const agentForbiddenHint: Partial<Record<Permission, string>> = {
  'plan.edit': 'Plans are created and edited by humans. Ask a contributor or leave a question.',
  'task.edit':
    'Agents cannot create or delete tasks or change their links. Claim a task and update its status, notes and evidence, or ask a question on the task.',
  'task.delete': 'Only human maintainers delete tasks.',
  'task.force': 'Only human maintainers can force this. Set the task to in_review instead.',
  'mandate.grant':
    'Mandates are granted by humans in SpecHub (Vollmachten); agents cannot grant them.',
  'compliance.manage':
    'Subscriptions and applicability decisions are made by human maintainers. Propose a mapping instead (propose_mapping; REST: POST /api/v1/projects/{key}/mapping-proposals).',
  'working_agreement.edit': WORKING_AGREEMENT_AGENT_HINT,
};

/** Permissions no agent ever has, with the hint telling the agent what to do instead. */
const humanOnlyHint: Partial<Record<Permission, string>> = {
  'spec.approve':
    'Submit the revision for review (request a review) instead; a human maintainer approves it.',
  'decision.decide': 'A human maintainer must accept it; leave a comment or question instead.',
  'question.answer':
    'Questions are answered by humans. Leave a comment or ask a follow-up question instead.',
  'deviation.approve':
    'Deviations are approved by humans. Propose the deviation (propose_mapping) and ask a maintainer or compliance manager to approve it.',
};
const humanOnly = new Set<Permission>(Object.keys(humanOnlyHint) as Permission[]);

export type Membership = {
  role?: ProjectRole | undefined;
  agentScope?: 'read' | 'propose' | undefined;
};

export function can(
  actor: Actor,
  perm: Permission,
  m: Membership,
  isWorkspaceAdmin = false,
): boolean {
  if (actor.kind === 'agent') {
    if (humanOnly.has(perm)) return false;
    if (!m.agentScope) return false;
    if (m.agentScope === 'read') return perm === 'project.read';
    return proposeAgentPermissions.has(perm);
  }
  if (perm in agentOnlyHint) return false;
  if (
    isWorkspaceAdmin &&
    (perm === 'project.read' || perm === 'project.admin' || perm === 'audit.read')
  )
    return true;
  if (!m.role) return false;
  return roleRank[m.role] >= roleRank[minimumRole[perm]];
}

/**
 * Marks a refusal with the permission it concerns, for the security event `authz.denied`
 * (REQ-1.37). The permission is not part of the response.
 */
function markPermission(e: unknown, perm: string): unknown {
  if (e instanceof DomainError && e.permission === undefined) e.permission = perm;
  return e;
}

export function assertCan(
  actor: Actor,
  perm: Permission,
  m: Membership,
  isWorkspaceAdmin = false,
): void {
  try {
    assertCanUnmarked(actor, perm, m, isWorkspaceAdmin);
  } catch (e) {
    throw markPermission(e, perm);
  }
}

function assertCanUnmarked(
  actor: Actor,
  perm: Permission,
  m: Membership,
  isWorkspaceAdmin = false,
): void {
  if (can(actor, perm, m, isWorkspaceAdmin)) return;
  if (actor.kind === 'agent' && perm === 'question.answer') {
    throw new DomainError('FORBIDDEN', 'Only humans can answer questions.', {
      hint: humanOnlyHint[perm]!,
    });
  }
  if (actor.kind === 'agent' && humanOnly.has(perm)) {
    throw new DomainError('HUMAN_APPROVAL_REQUIRED', 'Approval requires a human.', {
      hint: humanOnlyHint[perm]!,
    });
  }
  if (actor.kind === 'agent') {
    if (!m.agentScope)
      throw new DomainError('FORBIDDEN', 'This agent has no access to the project.');
    const hint = agentForbiddenHint[perm];
    if (hint !== undefined) {
      throw new DomainError('FORBIDDEN', `Agents are not allowed to ${perm}.`, { hint });
    }
    throw new DomainError('SCOPE_INSUFFICIENT', `Scope "${m.agentScope}" does not allow ${perm}.`, {
      hint: 'A token with scope "propose" is required. Ask a project admin for one.',
    });
  }
  if (!m.role && !isWorkspaceAdmin) {
    throw new DomainError('NOT_FOUND', 'Project not found');
  }
  const agentOnly = agentOnlyHint[perm];
  if (agentOnly !== undefined) {
    throw new DomainError('FORBIDDEN', `Only agents can ${perm}.`, { hint: agentOnly });
  }
  throw new DomainError('FORBIDDEN', `Role "${m.role ?? 'none'}" does not allow ${perm}.`, {
    hint: `Required role: ${minimumRole[perm]} or higher.`,
  });
}

// ---------------------------------------------------------------------------------------------
// Workspace level: compliance catalogs (SPEC-2, ADR-17, REQ-2.16)

/**
 * `catalog.edit` = create/update catalogs and any draft, submit/withdraw; `catalog.propose` =
 * create a draft from edits and change/submit/withdraw own drafts; `catalog.moderate` =
 * resolve any comment thread; `catalog.manage_scopes` = agent catalog scopes.
 */
export type CatalogPermission =
  | 'catalog.read'
  | 'catalog.edit'
  | 'catalog.propose'
  | 'catalog.approve'
  | 'catalog.comment'
  | 'catalog.moderate'
  | 'catalog.manage_scopes';

/** The caller's standing for catalogs: workspace role (humans) or catalog scope (agents). */
export type CatalogStanding = {
  complianceManager?: boolean | undefined;
  agentScope?: 'read' | 'propose' | undefined;
};

/** Agents with catalog scope `propose`; `read` agents only read. Never approvals. */
const proposeAgentCatalogPermissions = new Set<CatalogPermission>([
  'catalog.read',
  'catalog.propose',
  'catalog.comment',
]);

/** Every human of the workspace reads catalogs; everything else needs the compliance manager role. */
export function canCatalog(actor: Actor, perm: CatalogPermission, s: CatalogStanding): boolean {
  if (actor.kind === 'agent') {
    if (!s.agentScope) return false;
    if (s.agentScope === 'read') return perm === 'catalog.read';
    return proposeAgentCatalogPermissions.has(perm);
  }
  if (perm === 'catalog.read') return true;
  return !!s.complianceManager;
}

export function assertCanCatalog(
  actor: Actor,
  perm: CatalogPermission,
  s: CatalogStanding,
  catalogKey?: string,
): void {
  try {
    assertCanCatalogUnmarked(actor, perm, s, catalogKey);
  } catch (e) {
    throw markPermission(e, perm);
  }
}

function assertCanCatalogUnmarked(
  actor: Actor,
  perm: CatalogPermission,
  s: CatalogStanding,
  catalogKey?: string,
): void {
  if (canCatalog(actor, perm, s)) return;
  const what = catalogKey ? `catalog ${catalogKey}` : 'catalogs';
  if (actor.kind === 'agent') {
    if (perm === 'catalog.approve') {
      throw new DomainError(
        'HUMAN_APPROVAL_REQUIRED',
        'Approving a catalog revision requires a human.',
        {
          hint: 'Request a review instead (request_review; REST: POST /api/v1/catalogs/{key}/revisions/{n}/submit); a compliance manager approves it.',
        },
      );
    }
    if (!s.agentScope) {
      throw new DomainError('FORBIDDEN', `This agent has no access to ${what}.`, {
        hint: 'A compliance manager grants agents a catalog scope (read or propose).',
      });
    }
    if (perm === 'catalog.propose' || perm === 'catalog.comment') {
      throw new DomainError('SCOPE_INSUFFICIENT', `Catalog scope "read" does not allow ${perm}.`, {
        hint: 'A catalog scope "propose" is required. Ask a compliance manager for one.',
      });
    }
    throw new DomainError('FORBIDDEN', `Agents are not allowed to ${perm}.`, {
      hint: 'Agents propose catalog changes (propose_catalog_change; REST: POST /api/v1/catalogs/{key}/revisions with edits); compliance managers create, edit and approve catalogs.',
    });
  }
  throw new DomainError(
    'FORBIDDEN',
    `Only compliance managers may ${perm.replace('catalog.', '').replace('_', ' ')} ${what}.`,
    {
      hint: 'Ask a workspace admin to grant you the workspace role compliance_manager, or ask a compliance manager.',
    },
  );
}
