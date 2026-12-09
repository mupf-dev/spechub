import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import type { ApprovalView } from '../src/api/types';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import {
  canOverride,
  isSolo,
  MAX_OVERRIDE_REASON,
  overrideReason,
  overrides,
} from '../src/lib/review';

/** Solo mode helpers (REQ-1.28, ADR-20). */

const blocked = (details: unknown) => new ApiError(409, { code: 'APPROVAL_BLOCKED', details });

describe('solo mode helpers', () => {
  it('isSolo only for approvalMode solo', () => {
    expect(isSolo({ approvalMode: 'solo' })).toBe(true);
    expect(isSolo({ approvalMode: 'team' })).toBe(false);
    expect(isSolo(undefined)).toBe(false);
    expect(isSolo(null)).toBe(false);
  });

  it('canOverride: APPROVAL_BLOCKED in solo mode (server flag or project mode)', () => {
    expect(canOverride(blocked({ overrideAllowed: true }))).toBe(true);
    expect(canOverride(blocked({ solo: true }))).toBe(true);
    expect(canOverride(blocked({}), { approvalMode: 'solo' })).toBe(true);
    expect(canOverride(blocked({}), { approvalMode: 'team' })).toBe(false);
    expect(canOverride(blocked(undefined))).toBe(false);
    expect(canOverride(new ApiError(409, { code: 'CONFLICT' }), { approvalMode: 'solo' })).toBe(
      false,
    );
    expect(canOverride(new Error('x'), { approvalMode: 'solo' })).toBe(false);
  });

  it('overrideReason trims and requires 1..2000 characters', () => {
    expect(overrideReason('  why  ')).toBe('why');
    expect(overrideReason('')).toBeNull();
    expect(overrideReason('   \n ')).toBeNull();
    expect(overrideReason('x'.repeat(MAX_OVERRIDE_REASON))).toHaveLength(2000);
    expect(overrideReason('x'.repeat(MAX_OVERRIDE_REASON + 1))).toBeNull();
  });

  it('overrides picks only approvals with override', () => {
    const a = (userId: string, override: boolean): ApprovalView => ({
      userId,
      displayName: userId,
      approvedAt: '2026-12-09T10:00:00Z',
      override,
      overrideReason: override ? 'r' : null,
      openPoints: null,
    });
    expect(overrides([a('u1', false), a('u2', true)]).map((x) => x.userId)).toEqual(['u2']);
    expect(overrides(undefined)).toEqual([]);
  });

  it('catalogues carry the solo mode texts in both languages', () => {
    expect(de['review.soloOverrideBadge']).toBe('Freigegeben im Einzelmodus (mit Übersteuerung)');
    expect(de['review.overrideApprove']).toBe('Übersteuern und freigeben');
    expect(de['settings.approvalMode.solo']).toBe('Einzelmodus');
    expect(de['review.soloHint']).toBe(
      'Einzelmodus: mit Begründung übersteuern oder Punkte erledigen.',
    );
    expect(en['review.soloOverrideBadge']).toBe('Approved in solo mode (with override)');
  });
});
