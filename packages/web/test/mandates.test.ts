import { describe, expect, it } from 'vitest';
import type { AgentView, MandateView, ProjectView } from '../src/api/types';
import { de } from '../src/i18n/de';
import {
  delegableActions,
  delegationProjects,
  eligibleMandateAgents,
  sortMandates,
  validMandateDays,
} from '../src/lib/chat';

/** Vollmachten (REQ-1.29, ADR-21). */

const project = (over: Partial<ProjectView>): ProjectView => ({
  key: 'SOLO',
  name: 'Solo',
  description: '',
  requiredApprovals: 1,
  authorMayApprove: false,
  approvalMode: 'solo',
  chatDecisions: 'delegation',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  myRole: 'maintainer',
  ...over,
});

const agent = (over: Partial<AgentView>): AgentView => ({
  id: 'a',
  name: 'claude',
  description: '',
  disabledAt: null,
  scopes: [{ project: 'SOLO', scope: 'propose' }],
  catalogScopes: [],
  ...over,
});

const mandate = (over: Partial<MandateView>): MandateView => ({
  id: 'm',
  project: 'SOLO',
  human: { userId: 'u', displayName: 'Maria' },
  agent: { id: 'a', name: 'claude' },
  actions: ['approve_revision'],
  createdAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-20T00:00:00.000Z',
  revokedAt: null,
  status: 'active',
  ...over,
});

describe('mandate helpers', () => {
  it('only actions the member may take themselves can be delegated', () => {
    expect(delegableActions('reader')).toEqual([]);
    expect(delegableActions(null)).toEqual([]);
    expect(delegableActions('contributor')).toEqual(['resolve_thread', 'answer_question']);
    expect(delegableActions('maintainer')).toEqual([
      'approve_revision',
      'accept_decision',
      'reject_decision',
      'resolve_thread',
      'answer_question',
    ]);
    expect(delegableActions('admin')).toHaveLength(5);
  });

  it('projects: delegation mode and a delegable role', () => {
    const ps = [
      project({}),
      project({ key: 'TEAM', approvalMode: 'team', chatDecisions: 'confirm' }),
      project({ key: 'READ', myRole: 'reader' }),
      project({ key: 'OLD', chatDecisions: undefined }),
    ];
    expect(delegationProjects(ps).map((p) => p.key)).toEqual(['SOLO']);
    expect(delegationProjects(undefined)).toEqual([]);
  });

  it('agents: active with scope propose in the project', () => {
    const as = [
      agent({}),
      agent({ id: 'b', scopes: [{ project: 'SOLO', scope: 'read' }] }),
      agent({ id: 'c', disabledAt: '2026-12-02T00:00:00.000Z' }),
      agent({ id: 'd', scopes: [{ project: 'OTHER', scope: 'propose' }] }),
    ];
    expect(eligibleMandateAgents(as, 'SOLO').map((a) => a.id)).toEqual(['a']);
    expect(eligibleMandateAgents(undefined, 'SOLO')).toEqual([]);
  });

  it('expiry 1–30 whole days; active mandates first, soonest expiry first', () => {
    expect(validMandateDays(1)).toBe(true);
    expect(validMandateDays(30)).toBe(true);
    expect(validMandateDays(0)).toBe(false);
    expect(validMandateDays(31)).toBe(false);
    expect(validMandateDays(1.5)).toBe(false);
    const sorted = sortMandates([
      mandate({ id: '1', status: 'revoked', expiresAt: '2026-12-10T00:00:00.000Z' }),
      mandate({ id: '2', expiresAt: '2026-12-25T00:00:00.000Z' }),
      mandate({ id: '3', expiresAt: '2026-12-15T00:00:00.000Z' }),
    ]);
    expect(sorted.map((m) => m.id)).toEqual(['3', '2', '1']);
  });

  it('every mandate status has a label', () => {
    for (const s of ['active', 'expired', 'revoked'])
      expect(de).toHaveProperty([`mandates.status.${s}`]);
  });
});
