import { describe, expect, it } from 'vitest';
import type { MemberView, WorkingAgreementView } from '../src/api/types';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import {
  editorStartText,
  hasAgreementChange,
  reviewerCandidates,
  staleReviewers,
  toggleReviewer,
  withPrevious,
} from '../src/lib/working-agreement';

const view = (over: Partial<WorkingAgreementView> = {}): WorkingAgreementView => ({
  project: 'SHOP',
  source: 'workspace',
  text: '- Default rule',
  effectiveVersion: 1,
  updatedAt: '2026-12-15T10:00:00.000Z',
  updatedBy: 'SpecHub',
  note: '',
  version: 0,
  ownText: '',
  canEdit: true,
  ...over,
});

const member = (userId: string, role: MemberView['role']): MemberView => ({
  userId,
  displayName: userId,
  email: null,
  role,
});

describe('working agreement (REQ-1.32)', () => {
  it('starts editing a project without own agreement from the workspace default', () => {
    expect(editorStartText(view())).toBe('- Default rule');
    expect(editorStartText(view({ source: 'project', ownText: '- Own', text: '- Own' }))).toBe(
      '- Own',
    );
    expect(editorStartText(view({ project: null, source: 'none', text: '' }))).toBe('');
  });

  it('detects changes against the record’s own text', () => {
    expect(hasAgreementChange(view({ ownText: 'a\nb' }), 'a\r\nb')).toBe(false);
    expect(hasAgreementChange(view(), '- Default rule')).toBe(true);
  });

  it('pairs each version with its predecessor for the diff', () => {
    const v = (n: number) => ({
      version: n,
      text: `v${n}`,
      note: '',
      author: 'A',
      authorKind: 'human' as const,
      createdAt: '2026-12-15T10:00:00.000Z',
    });
    const pairs = withPrevious([v(3), v(2), v(1)]);
    expect(pairs.map((p) => [p.version.version, p.previous?.version ?? null])).toEqual([
      [3, 2],
      [2, 1],
      [1, null],
    ]);
  });

  it('offers contributor+ members as default reviewers and flags ineligible ones', () => {
    const members = [member('a', 'admin'), member('c', 'contributor'), member('r', 'reader')];
    expect(reviewerCandidates(members).map((m) => m.userId)).toEqual(['a', 'c']);
    expect(staleReviewers(['a', 'r', 'gone'], members)).toEqual(['r', 'gone']);
    expect(toggleReviewer(['a'], 'c', true)).toEqual(['a', 'c']);
    expect(toggleReviewer(['a', 'c'], 'c', true)).toEqual(['a', 'c']);
    expect(toggleReviewer(['a', 'c'], 'a', false)).toEqual(['c']);
  });

  it('has German and English texts for the tab, sources and settings', () => {
    for (const k of [
      'project.tab.agreement',
      'agreement.source.project',
      'agreement.source.workspace',
      'agreement.source.none',
      'settings.defaultReviewers',
    ] as const) {
      expect(de[k]).toBeTruthy();
      expect(en[k]).toBeTruthy();
    }
    expect(de['project.tab.agreement']).toBe('Arbeitsweise');
  });
});
