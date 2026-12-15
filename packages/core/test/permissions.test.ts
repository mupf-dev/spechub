import { describe, expect, it } from 'vitest';
import type { Actor, ProjectRole } from '../src/actor.ts';
import { assertCan, can, type Permission } from '../src/permissions.ts';

const human: Actor = { kind: 'human', userId: 'u', displayName: 'U', isWorkspaceAdmin: false };
const agent: Actor = { kind: 'agent', agentId: 'a', tokenId: 't', displayName: 'A' };

const PERMS: Permission[] = [
  'project.read',
  'project.admin',
  'spec.create',
  'spec.edit_draft',
  'spec.submit',
  'spec.approve',
  'spec.archive',
  'spec.import',
  'decision.propose',
  'decision.edit',
  'decision.decide',
  'decision.relink',
  'decision.import',
  'external_ref.add',
  'external_ref.remove',
  'review.request',
  'comment.create',
  'comment.moderate',
  'question.ask',
  'question.answer',
  'question.reopen',
  'audit.read',
  'plan.edit',
  'task.edit',
  'task.work',
  'task.delete',
  'task.force',
  'chat_decision.record',
  'mandate.grant',
  'compliance.manage',
  'compliance.propose',
  'deviation.approve',
  'working_agreement.edit',
];

const CONTRIBUTE: Permission[] = [
  'spec.create',
  'spec.edit_draft',
  'spec.submit',
  'decision.propose',
  'decision.edit',
  'external_ref.add',
  'review.request',
  'comment.create',
  'question.ask',
];

// ADR-8 matrix: which permission each role / scope has.
const expected: Record<string, Permission[]> = {
  none: [],
  reader: ['project.read'],
  contributor: [
    'project.read',
    ...CONTRIBUTE,
    'question.answer',
    'plan.edit',
    'task.edit',
    'task.work',
    'mandate.grant',
    'compliance.propose',
  ],
  maintainer: [
    'project.read',
    ...CONTRIBUTE,
    'spec.approve',
    'spec.archive',
    'spec.import',
    'decision.decide',
    'decision.relink',
    'decision.import',
    'external_ref.remove',
    'question.answer',
    'comment.moderate',
    'question.reopen',
    'audit.read',
    'plan.edit',
    'task.edit',
    'task.work',
    'task.delete',
    'task.force',
    'mandate.grant',
    'compliance.manage',
    'compliance.propose',
    'deviation.approve',
    'working_agreement.edit',
  ],
  // Recording chat decisions is agent-only (REQ-1.29, ADR-21).
  admin: PERMS.filter((p) => p !== 'chat_decision.record'),
  'agent:none': [],
  'agent:read': ['project.read'],
  'agent:propose': [
    'project.read',
    ...CONTRIBUTE,
    'task.work',
    'chat_decision.record',
    'compliance.propose',
  ],
};

describe('permission matrix (ADR-8)', () => {
  for (const role of ['reader', 'contributor', 'maintainer', 'admin'] as ProjectRole[]) {
    for (const perm of PERMS) {
      it(`${role} ${expected[role]!.includes(perm) ? 'may' : 'may not'} ${perm}`, () => {
        expect(can(human, perm, { role })).toBe(expected[role]!.includes(perm));
      });
    }
  }

  for (const perm of PERMS) {
    it(`non-member may not ${perm}`, () => {
      expect(can(human, perm, {})).toBe(false);
    });
  }

  for (const [label, scope] of [
    ['agent:none', undefined],
    ['agent:read', 'read'],
    ['agent:propose', 'propose'],
  ] as const) {
    for (const perm of PERMS) {
      it(`${label} ${expected[label]!.includes(perm) ? 'may' : 'may not'} ${perm}`, () => {
        expect(can(agent, perm, { agentScope: scope })).toBe(expected[label]!.includes(perm));
      });
    }
  }

  it('an agent role never grants anything; only scopes count', () => {
    expect(can(agent, 'spec.approve', { role: 'admin', agentScope: 'propose' })).toBe(false);
  });

  it('workspace admins may read and administer projects but not approve without a role', () => {
    expect(can(human, 'project.read', {}, true)).toBe(true);
    expect(can(human, 'project.admin', {}, true)).toBe(true);
    expect(can(human, 'spec.approve', {}, true)).toBe(false);
    expect(can(human, 'spec.edit_draft', {}, true)).toBe(false);
  });

  it('error codes: agent approval -> HUMAN_APPROVAL_REQUIRED with a hint', () => {
    expect(() => assertCan(agent, 'spec.approve', { agentScope: 'propose' })).toThrow(
      expect.objectContaining({
        code: 'HUMAN_APPROVAL_REQUIRED',
        hint: expect.stringContaining('review'),
      }),
    );
  });

  it('agent accepting a decision -> HUMAN_APPROVAL_REQUIRED with the decision hint', () => {
    expect(() => assertCan(agent, 'decision.decide', { agentScope: 'propose' })).toThrow(
      expect.objectContaining({
        code: 'HUMAN_APPROVAL_REQUIRED',
        hint: 'A human maintainer must accept it; leave a comment or question instead.',
      }),
    );
  });

  it('agents never answer questions (FORBIDDEN with hint); workspace admins read audit logs', () => {
    expect(() => assertCan(agent, 'question.answer', { agentScope: 'propose' })).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN', hint: expect.stringContaining('humans') }),
    );
    expect(can(human, 'audit.read', {}, true)).toBe(true);
    expect(can(human, 'comment.create', {}, true)).toBe(false);
  });

  it('plans and tasks (ADR-8 row): agents claim/update/evidence only; others FORBIDDEN with hint', () => {
    expect(can(agent, 'task.work', { agentScope: 'propose' })).toBe(true);
    for (const perm of ['plan.edit', 'task.edit', 'task.delete', 'task.force'] as Permission[]) {
      expect(() => assertCan(agent, perm, { agentScope: 'propose' })).toThrow(
        expect.objectContaining({ code: 'FORBIDDEN', hint: expect.any(String) }),
      );
    }
    expect(() => assertCan(agent, 'task.work', { agentScope: 'read' })).toThrow(
      expect.objectContaining({ code: 'SCOPE_INSUFFICIENT' }),
    );
  });

  it('chat decisions (ADR-21): humans never record, agents never grant mandates', () => {
    expect(() => assertCan(human, 'chat_decision.record', { role: 'admin' })).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN', hint: expect.stringContaining('directly') }),
    );
    expect(() => assertCan(agent, 'mandate.grant', { agentScope: 'propose' })).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN', hint: expect.stringContaining('humans') }),
    );
    expect(() => assertCan(agent, 'chat_decision.record', { agentScope: 'read' })).toThrow(
      expect.objectContaining({ code: 'SCOPE_INSUFFICIENT' }),
    );
  });

  it('error codes: read scope -> SCOPE_INSUFFICIENT, no scope -> FORBIDDEN', () => {
    expect(() => assertCan(agent, 'spec.edit_draft', { agentScope: 'read' })).toThrow(
      expect.objectContaining({ code: 'SCOPE_INSUFFICIENT' }),
    );
    expect(() => assertCan(agent, 'project.read', {})).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });

  it('error codes: non-member -> NOT_FOUND (invisible), member without right -> FORBIDDEN', () => {
    expect(() => assertCan(human, 'project.read', {})).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    expect(() => assertCan(human, 'spec.edit_draft', { role: 'reader' })).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN', hint: expect.stringContaining('contributor') }),
    );
  });

  it('refusals carry the permission for the security event authz.denied (REQ-1.37)', () => {
    const refused = (fn: () => void) => {
      try {
        fn();
      } catch (e) {
        return e as { code: string; permission?: string };
      }
      throw new Error('not refused');
    };
    expect(refused(() => assertCan(human, 'spec.approve', { role: 'reader' }))).toMatchObject({
      code: 'FORBIDDEN',
      permission: 'spec.approve',
    });
    expect(
      refused(() => assertCan(agent, 'spec.approve', { agentScope: 'propose' })),
    ).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED', permission: 'spec.approve' });
  });
});
