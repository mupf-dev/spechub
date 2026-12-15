import type {
  AgentView,
  ApprovalMode,
  ChatDecisionAction,
  ChatDecisionView,
  ChatDecisionsMode,
  ChatOrigin,
  MandateView,
  ProjectRole,
  ProjectView,
} from '../api/types';

/**
 * Helpers for decisions taken in a chat with an agent (REQ-1.29, ADR-21): project setting,
 * inbox and the "im Chat entschieden" marks on approvals, decisions and audit entries.
 */

/** The project's mode; projects from older servers count as `confirm` (the default). */
export function chatModeOf(
  p: Pick<ProjectView, 'chatDecisions'> | null | undefined,
): ChatDecisionsMode {
  return p?.chatDecisions ?? 'confirm';
}

/** Delegation (Vollmacht) is only available in solo mode. */
export const delegationAllowed = (mode: ApprovalMode) => mode === 'solo';

/**
 * The chat mode to save together with an approval mode: leaving solo mode turns delegation
 * into confirmation, because the server refuses delegation in team mode.
 */
export function effectiveChatMode(
  chat: ChatDecisionsMode,
  approvalMode: ApprovalMode,
): ChatDecisionsMode {
  return chat === 'delegation' && !delegationAllowed(approvalMode) ? 'confirm' : chat;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Chat origin of an audit entry (`after.via === 'chat'`), else null. */
export function chatOriginOfAudit(after: unknown): ChatOrigin | null {
  if (!isObj(after) || after.via !== 'chat') return null;
  const rec = isObj(after.recordedBy) ? after.recordedBy : {};
  return {
    chatDecisionId: typeof after.chatDecisionId === 'string' ? after.chatDecisionId : '',
    mode: after.chatMode === 'delegation' ? 'delegation' : 'confirm',
    agentId: typeof rec.agentId === 'string' ? rec.agentId : '',
    agentLabel: typeof rec.label === 'string' ? rec.label : '',
    tokenId: typeof rec.tokenId === 'string' ? rec.tokenId : '',
    quote: typeof after.quote === 'string' ? after.quote : '',
    recordedAt: typeof after.recordedAt === 'string' ? after.recordedAt : '',
  };
}

/** Pending decisions waiting for the human (top-bar count). */
export const pendingChatDecisions = (items: ChatDecisionView[] | undefined) =>
  (items ?? []).filter((d) => d.status === 'pending');

/** Link to the object a chat decision is about. */
export function chatDecisionLink(
  d: Pick<ChatDecisionView, 'project' | 'action' | 'target'>,
): string {
  const tg = d.target;
  // Workspace-level decisions (catalogs, REQ-2.15) have no project.
  if (d.action === 'catalog.approve' || d.project === null) {
    const q = tg.revision != null ? `?revision=${tg.revision}` : '';
    return tg.catalog ? `/catalogs/${encodeURIComponent(tg.catalog)}${q}` : '/catalogs';
  }
  const p = `/projects/${encodeURIComponent(d.project)}`;
  switch (d.action) {
    case 'deviation.approve': {
      // Compliance tab with the control's decision open (ADR-23).
      const q = new URLSearchParams({ tab: 'compliance' });
      if (tg.catalog && tg.control) q.set('control', `${tg.catalog}/${tg.control}`);
      return `${p}?${q.toString()}`;
    }
    case 'approve_revision':
      return `${p}/specs/${encodeURIComponent(tg.spec ?? '')}?revision=${tg.revision ?? ''}`;
    case 'accept_decision':
    case 'reject_decision':
      return `${p}/decisions/${encodeURIComponent(tg.decision ?? '')}`;
    case 'resolve_thread':
    case 'answer_question':
      return p;
  }
}

/** Shortens a quote for one-line display; the tooltip keeps it complete. */
export function shortQuote(q: string, max = 140): string {
  const one = q.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export const CHAT_ACTIONS: readonly ChatDecisionAction[] = [
  'approve_revision',
  'accept_decision',
  'reject_decision',
  'resolve_thread',
  'answer_question',
];

// ---------------------------------------------------------------------------------------------
// Mandates (Vollmachten, delegation mode)

export const MAX_MANDATE_DAYS = 30;

const ROLE_RANK: Record<ProjectRole, number> = {
  reader: 0,
  contributor: 1,
  maintainer: 2,
  admin: 3,
};
/** Minimum role per action, mirroring the server's permission matrix (ADR-8). */
const ACTION_ROLE: Record<ChatDecisionAction, ProjectRole> = {
  approve_revision: 'maintainer',
  accept_decision: 'maintainer',
  reject_decision: 'maintainer',
  resolve_thread: 'contributor',
  answer_question: 'contributor',
};

/** Actions a member with this role may delegate (only what they may do themselves). */
export function delegableActions(role: ProjectRole | null | undefined): ChatDecisionAction[] {
  if (!role) return [];
  return CHAT_ACTIONS.filter((a) => ROLE_RANK[role] >= ROLE_RANK[ACTION_ROLE[a]]);
}

/** Projects in which the caller can grant mandates: delegation mode and a delegable role. */
export function delegationProjects(projects: ProjectView[] | undefined): ProjectView[] {
  return (projects ?? []).filter(
    (p) => chatModeOf(p) === 'delegation' && delegableActions(p.myRole).length > 0,
  );
}

/** Active agents with scope `propose` in the project (only they can record decisions). */
export function eligibleMandateAgents(
  agents: AgentView[] | undefined,
  project: string,
): AgentView[] {
  return (agents ?? []).filter(
    (a) => !a.disabledAt && a.scopes.some((s) => s.project === project && s.scope === 'propose'),
  );
}

/** Validates the expiry in whole days (1–30). */
export const validMandateDays = (days: number) =>
  Number.isInteger(days) && days >= 1 && days <= MAX_MANDATE_DAYS;

/** Active mandates first, then by expiry (soonest first). */
export function sortMandates(ms: MandateView[]): MandateView[] {
  const rank = (m: MandateView) => (m.status === 'active' ? 0 : 1);
  return [...ms].sort((a, b) => rank(a) - rank(b) || a.expiresAt.localeCompare(b.expiresAt));
}
