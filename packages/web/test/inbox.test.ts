import { afterEach, describe, expect, it } from 'vitest';
import { INBOX_KINDS, type InboxItem, type InboxReason } from '../src/api/types';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import { setLocale } from '../src/i18n';
import {
  actionLabel,
  factsText,
  groupInbox,
  inboxPath,
  inboxScope,
  isUrgent,
  kindLabel,
  reasonLabel,
} from '../src/lib/inbox';

/** Personal inbox „Zu erledigen“ in the UI (REQ-1.31). */

const REASONS: InboxReason[] = [
  'review_requested',
  'approval_needed',
  'decision_proposed',
  'task_in_review',
  'chat_decision_pending',
  'question_blocking',
  'question_open',
  'catalog_approval_needed',
  'mapping_proposed',
  'deviation_approval_needed',
  'deviation_overdue',
  'deviation_due',
  'threads_open',
];

const noTarget = {
  project: null,
  spec: null,
  revision: null,
  decision: null,
  task: null,
  question: null,
  catalog: null,
  control: null,
  chatDecision: null,
};

const item = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: 'spec_review:1',
  kind: 'spec_review',
  reason: 'approval_needed',
  why: 'This revision is in review and needs your approval.',
  project: 'SHOP',
  catalog: null,
  key: 'SPEC-2 r1',
  title: 'Invoices',
  since: '2026-12-15T09:00:00.000Z',
  facts: { by: 'Carl', approvals: 0, requiredApprovals: 2, deadline: null, count: null },
  ...over,
  target: { ...noTarget, project: 'SHOP', ...over.target },
});

afterEach(() => setLocale('de'));

describe('inbox catalogue entries', () => {
  it('every kind, reason and action has a German and an English label', () => {
    for (const k of INBOX_KINDS) {
      expect(de).toHaveProperty([`inbox.kind.${k}`]);
      expect(en).toHaveProperty([`inbox.kind.${k}`]);
    }
    for (const r of REASONS) {
      expect(de).toHaveProperty([`inbox.reason.${r}`]);
      expect(en).toHaveProperty([`inbox.reason.${r}`]);
    }
    expect(de['inbox.none']).toBe('Nichts zu tun.');
    expect(en['inbox.none']).toBe('Nothing to do.');
    expect(de['nav.inbox']).toBe('Zu erledigen');
    expect(en['nav.inbox']).toBe('To do');
  });

  it('labels follow the locale', () => {
    const i = item();
    expect(kindLabel('spec_review')).toBe('Reviews und Freigaben');
    expect(reasonLabel(i)).toBe('Wartet auf deine Freigabe');
    expect(actionLabel(i)).toBe('Prüfen und freigeben');
    expect(factsText(i)).toBe('0/2 Freigaben · von Carl');
    setLocale('en');
    expect(kindLabel('spec_review')).toBe('Reviews and approvals');
    expect(reasonLabel(i)).toBe('Waits for your approval');
    expect(actionLabel(i)).toBe('Review and approve');
    expect(factsText(i)).toBe('0/2 approvals · by Carl');
  });

  it('action labels per kind and reason', () => {
    expect(actionLabel(item({ reason: 'review_requested' }))).toBe('Reviewen');
    expect(actionLabel(item({ kind: 'decision', reason: 'decision_proposed' }))).toBe(
      'Entscheiden',
    );
    expect(actionLabel(item({ kind: 'deviation', reason: 'deviation_approval_needed' }))).toBe(
      'Prüfen und freigeben',
    );
    expect(actionLabel(item({ kind: 'deviation', reason: 'deviation_due' }))).toBe(
      'Abweichung öffnen',
    );
    expect(actionLabel(item({ kind: 'question', reason: 'question_open' }))).toBe('Beantworten');
  });
});

describe('grouping', () => {
  it('groups by kind in display order, leaves out empty kinds, keeps server totals', () => {
    const items = [
      item({ id: 'q1', kind: 'question', reason: 'question_blocking' }),
      item({ id: 's1' }),
      item({ id: 'd1', kind: 'decision', reason: 'decision_proposed' }),
      item({ id: 'q2', kind: 'question', reason: 'question_open' }),
    ];
    const groups = groupInbox(items, { question: 60 });
    expect(groups.map((g) => [g.kind, g.items.map((i) => i.id), g.total])).toEqual([
      ['spec_review', ['s1'], 1],
      ['decision', ['d1'], 1],
      ['question', ['q1', 'q2'], 60],
    ]);
    expect(groupInbox([])).toEqual([]);
  });

  it('urgent: blocking questions and overdue deviations', () => {
    expect(isUrgent(item({ kind: 'question', reason: 'question_blocking' }))).toBe(true);
    expect(isUrgent(item({ kind: 'deviation', reason: 'deviation_overdue' }))).toBe(true);
    expect(isUrgent(item({ kind: 'question', reason: 'question_open' }))).toBe(false);
  });
});

describe('deep links', () => {
  it('points every kind at the page where it is handled', () => {
    expect(inboxPath(item({ target: { ...noTarget, spec: 'SPEC-2', revision: 1 } }))).toBe(
      '/projects/SHOP/specs/SPEC-2?revision=1',
    );
    expect(
      inboxPath(
        item({
          kind: 'comment_thread',
          reason: 'threads_open',
          target: { ...noTarget, spec: 'SPEC-2', revision: 3 },
        }),
      ),
    ).toBe('/projects/SHOP/specs/SPEC-2?revision=3');
    expect(inboxPath(item({ kind: 'decision', target: { ...noTarget, decision: 'ADR-3' } }))).toBe(
      '/projects/SHOP/decisions/ADR-3',
    );
    expect(inboxPath(item({ kind: 'task_review', target: { ...noTarget, task: 'TASK-4' } }))).toBe(
      '/projects/SHOP/tasks/TASK-4',
    );
    expect(
      inboxPath(item({ kind: 'chat_decision', target: { ...noTarget, chatDecision: 'x' } })),
    ).toBe('/chat-decisions');
    expect(
      inboxPath(item({ kind: 'question', target: { ...noTarget, spec: 'SPEC-1', question: 'q' } })),
    ).toBe('/projects/SHOP/specs/SPEC-1');
    expect(
      inboxPath(item({ kind: 'question', target: { ...noTarget, task: 'TASK-2', question: 'q' } })),
    ).toBe('/projects/SHOP/tasks/TASK-2');
    const cat = item({
      kind: 'catalog_review',
      project: null,
      catalog: 'ISO27001',
      target: { ...noTarget, catalog: 'ISO27001', revision: 2 },
    });
    expect(inboxPath({ ...cat, target: { ...cat.target, project: null } })).toBe(
      '/catalogs/ISO27001?revision=2',
    );
    const dev = item({
      kind: 'deviation',
      reason: 'deviation_overdue',
      catalog: 'ISO27001',
      target: { ...noTarget, catalog: 'ISO27001', control: 'A.8.24' },
    });
    expect(inboxPath(dev)).toBe('/projects/SHOP?tab=compliance&control=ISO27001%2FA.8.24');
    expect(new URLSearchParams(inboxPath(dev).split('?')[1]).get('control')).toBe(
      'ISO27001/A.8.24',
    );
    expect(inboxScope(dev)).toBe('SHOP · ISO27001');
    expect(inboxScope({ ...cat, project: null })).toBe('ISO27001');
  });

  it('REQ-2.18: mapping proposals are one item per catalog linking the filtered proposals', () => {
    const mp = item({
      kind: 'mapping_proposal',
      reason: 'mapping_proposed',
      catalog: 'ISO 27001',
      key: 'ISO 27001',
      title: 'ISO/IEC 27001:2022',
      facts: { by: 'mapper', approvals: null, requiredApprovals: null, deadline: null, count: 240 },
      target: { ...noTarget, catalog: 'ISO 27001' },
    });
    const path = inboxPath(mp);
    expect(path).toBe('/projects/SHOP?tab=compliance&proposals=ISO%2027001');
    expect(new URLSearchParams(path.split('?')[1]).get('proposals')).toBe('ISO 27001');
    expect(factsText(mp)).toBe('240 Vorschläge · von mapper');
    setLocale('en');
    expect(factsText(mp)).toBe('240 proposals · by mapper');
  });

  it('facts: deadline and open threads', () => {
    expect(
      factsText(
        item({
          kind: 'deviation',
          facts: {
            by: null,
            approvals: null,
            requiredApprovals: null,
            deadline: '2026-12-31',
            count: null,
          },
        }),
      ),
    ).toBe('Frist 2026-12-31');
    expect(
      factsText(
        item({
          kind: 'comment_thread',
          facts: { by: null, approvals: null, requiredApprovals: null, deadline: null, count: 3 },
        }),
      ),
    ).toBe('3 offen');
  });
});
