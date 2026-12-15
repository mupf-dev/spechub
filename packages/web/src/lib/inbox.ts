import { INBOX_KINDS, type InboxItem, type InboxKind } from '../api/types';
import { t, type MessageKey } from '../i18n';

/** Personal inbox „Zu erledigen“ (REQ-1.31): grouping, labels and deep links. */

const enc = encodeURIComponent;
const projectPath = (p: string) => `/projects/${enc(p)}`;

/** Where an item is handled in the web UI. */
export function inboxPath(i: InboxItem): string {
  const { target: x } = i;
  const p = x.project ?? i.project ?? '';
  switch (i.kind) {
    case 'spec_review':
    case 'comment_thread':
      return `${projectPath(p)}/specs/${enc(x.spec ?? '')}?revision=${x.revision ?? ''}`;
    case 'decision':
      return `${projectPath(p)}/decisions/${enc(x.decision ?? '')}`;
    case 'task_review':
      return `${projectPath(p)}/tasks/${enc(x.task ?? '')}`;
    case 'chat_decision':
      return '/chat-decisions';
    case 'question':
      if (x.spec) return `${projectPath(p)}/specs/${enc(x.spec)}`;
      if (x.task) return `${projectPath(p)}/tasks/${enc(x.task)}`;
      return projectPath(p);
    case 'catalog_review':
      return `/catalogs/${enc(x.catalog ?? i.catalog ?? '')}?revision=${x.revision ?? ''}`;
    case 'mapping_proposal':
      // One item per project and catalog (REQ-2.18): the filtered proposals inbox.
      return `${projectPath(p)}?tab=compliance&proposals=${enc(x.catalog ?? i.catalog ?? '')}`;
    case 'deviation':
      return `${projectPath(p)}?tab=compliance&control=${enc(`${x.catalog ?? i.catalog}/${x.control}`)}`;
  }
}

export type InboxGroup = { kind: InboxKind; items: InboxItem[]; total: number };

/**
 * Items grouped by kind in display order; empty kinds are left out. `total` is the server
 * count of the kind (may exceed the items shown, at most 50 per kind).
 */
export function groupInbox(
  items: InboxItem[],
  counts?: Partial<Record<InboxKind, number>>,
): InboxGroup[] {
  return INBOX_KINDS.map((kind) => {
    const of = items.filter((i) => i.kind === kind);
    return { kind, items: of, total: Math.max(counts?.[kind] ?? 0, of.length) };
  }).filter((g) => g.items.length > 0);
}

export const kindLabel = (k: InboxKind) => t(`inbox.kind.${k}` as MessageKey);

/** Why the item waits for me, in the UI language. */
export const reasonLabel = (i: InboxItem) => t(`inbox.reason.${i.reason}` as MessageKey);

/** Text of the action button. */
export function actionLabel(i: InboxItem): string {
  const key: Record<InboxKind, MessageKey> = {
    spec_review: i.reason === 'review_requested' ? 'inbox.action.review' : 'inbox.action.approve',
    decision: 'inbox.action.decide',
    task_review: 'inbox.action.task',
    chat_decision: 'inbox.action.confirm',
    question: 'inbox.action.answer',
    catalog_review: 'inbox.action.approve',
    mapping_proposal: 'inbox.action.proposal',
    deviation:
      i.reason === 'deviation_approval_needed' ? 'inbox.action.approve' : 'inbox.action.deviation',
    comment_thread: 'inbox.action.threads',
  };
  return t(key[i.kind]);
}

/** Short facts after the title: approvals, deadline, open threads, who. */
export function factsText(i: InboxItem): string {
  const f = i.facts;
  const parts: string[] = [];
  if (f.approvals !== null && f.requiredApprovals !== null)
    parts.push(t('inbox.facts.approvals', { n: f.approvals, of: f.requiredApprovals }));
  if (f.deadline !== null) parts.push(t('inbox.facts.deadline', { date: f.deadline }));
  if (f.count !== null)
    parts.push(
      t(i.kind === 'mapping_proposal' ? 'inbox.facts.proposals' : 'inbox.facts.threads', {
        n: f.count,
      }),
    );
  if (f.by !== null && f.by !== '') parts.push(t('inbox.facts.by', { who: f.by }));
  return parts.join(' · ');
}

/** Where the item lives: project key, catalog or both. */
export function inboxScope(i: InboxItem): string {
  if (i.project && i.catalog) return `${i.project} · ${i.catalog}`;
  return i.project ?? i.catalog ?? '';
}

/** Urgent items (highlighted): blocking questions and overdue deviations. */
export const isUrgent = (i: InboxItem) =>
  i.reason === 'question_blocking' || i.reason === 'deviation_overdue';
