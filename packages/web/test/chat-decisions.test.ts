import { describe, expect, it } from 'vitest';
import type { ChatDecisionView } from '../src/api/types';
import { de } from '../src/i18n/de';
import {
  CHAT_ACTIONS,
  chatDecisionLink,
  chatModeOf,
  chatOriginOfAudit,
  delegationAllowed,
  effectiveChatMode,
  pendingChatDecisions,
  shortQuote,
} from '../src/lib/chat';

/** Chat decisions in the UI (REQ-1.29, ADR-21). */

const d = (over: Partial<ChatDecisionView> = {}): ChatDecisionView => ({
  id: '1',
  project: 'SHOP',
  human: { userId: 'u', displayName: 'Maria' },
  agent: { id: 'a', name: 'claude' },
  tokenId: 't',
  mode: 'confirm',
  action: 'approve_revision',
  target: { spec: 'SPEC-1', revision: 2, decision: null, thread: null, question: null },
  targetLabel: 'SPEC-1 revision 2',
  payload: {},
  quote: 'Ja, abnehmen.',
  status: 'pending',
  createdAt: '2026-12-09T10:00:00.000Z',
  decidedAt: null,
  ...over,
});

describe('chat decision helpers', () => {
  it('mode: default confirm for older servers; delegation only in solo mode', () => {
    expect(chatModeOf({})).toBe('confirm');
    expect(chatModeOf({ chatDecisions: 'off' })).toBe('off');
    expect(delegationAllowed('solo')).toBe(true);
    expect(delegationAllowed('team')).toBe(false);
    expect(effectiveChatMode('delegation', 'team')).toBe('confirm');
    expect(effectiveChatMode('delegation', 'solo')).toBe('delegation');
    expect(effectiveChatMode('off', 'team')).toBe('off');
  });

  it('reads the chat origin from an audit entry; null for normal entries', () => {
    expect(chatOriginOfAudit({ status: 'approved' })).toBeNull();
    expect(chatOriginOfAudit(null)).toBeNull();
    expect(
      chatOriginOfAudit({
        status: 'approved',
        via: 'chat',
        quote: 'Ja.',
        chatMode: 'delegation',
        chatDecisionId: 'c',
        recordedAt: '2026-12-09T10:00:00.000Z',
        recordedBy: { agentId: 'a', label: 'claude', tokenId: 't' },
      }),
    ).toEqual({
      chatDecisionId: 'c',
      mode: 'delegation',
      agentId: 'a',
      agentLabel: 'claude',
      tokenId: 't',
      quote: 'Ja.',
      recordedAt: '2026-12-09T10:00:00.000Z',
    });
  });

  it('pending filter, links and short quotes', () => {
    expect(
      pendingChatDecisions([d(), d({ id: '2', status: 'confirmed' })]).map((x) => x.id),
    ).toEqual(['1']);
    expect(pendingChatDecisions(undefined)).toEqual([]);
    expect(chatDecisionLink(d())).toBe('/projects/SHOP/specs/SPEC-1?revision=2');
    expect(
      chatDecisionLink(
        d({
          action: 'accept_decision',
          target: { spec: null, revision: null, decision: 'ADR-3', thread: null, question: null },
        }),
      ),
    ).toBe('/projects/SHOP/decisions/ADR-3');
    expect(chatDecisionLink(d({ action: 'answer_question' }))).toBe('/projects/SHOP');
    expect(shortQuote('a\n  b')).toBe('a b');
    expect(shortQuote('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('every action and status has a label', () => {
    for (const a of CHAT_ACTIONS) expect(de).toHaveProperty([`chat.action.${a}`]);
    for (const s of ['pending', 'confirmed', 'discarded', 'applied'])
      expect(de).toHaveProperty([`chat.status.${s}`]);
    for (const m of ['off', 'confirm', 'delegation']) {
      expect(de).toHaveProperty([`settings.chatDecisions.${m}`]);
      expect(de).toHaveProperty([`settings.chatDecisions.${m}Help`]);
    }
  });
});
