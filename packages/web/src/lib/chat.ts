import type {
  ApprovalMode,
  ChatDecisionAction,
  ChatDecisionView,
  ChatDecisionsMode,
  ChatOrigin,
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
  const p = `/projects/${encodeURIComponent(d.project)}`;
  const tg = d.target;
  switch (d.action) {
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
