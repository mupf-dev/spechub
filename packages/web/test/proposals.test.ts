import { describe, expect, it } from 'vitest';
import type { ApplicabilityProposalView, BulkProposalResult } from '../src/api/compliance-types';
import { complianceDe } from '../src/i18n/compliance.de';
import { complianceEn } from '../src/i18n/compliance.en';
import { format } from '../src/i18n';
import {
  allState,
  chunks,
  countByProposedStatus,
  emptyProposalFilter,
  failedItems,
  filterProposals,
  isFiltering,
  mergeResults,
  proposalCatalogs,
  proposalMappingText,
  toggleAll,
  toggleOne,
  visibleSelection,
} from '../src/lib/proposals';

/** Bulk review of mapping proposals in the Compliance tab (SPEC-2 REQ-2.18). */

const prop = (
  id: string,
  over: Partial<ApplicabilityProposalView> = {},
): ApplicabilityProposalView => ({
  id,
  project: 'SHOP',
  catalog: 'ISO',
  control: `A.${id}`,
  proposed: { status: 'applicable', requirements: ['REQ-1.1'] },
  note: '',
  state: 'open',
  proposedBy: 'mapper',
  proposedByKind: 'agent',
  proposedById: 'a1',
  createdAt: '2026-12-15T09:00:00.000Z',
  decidedAt: null,
  decidedBy: null,
  reason: null,
  version: 1,
  ...over,
});

const ps = [
  prop('1'),
  prop('2', { proposed: { status: 'not_applicable', justification: 'No servers.' } }),
  prop('3', {
    catalog: 'BSI',
    proposed: {
      status: 'deviation',
      justification: 'Vendor fix.',
      deviation: { owner: 'u1', deadline: '2027-03-01' },
    },
  }),
  prop('4', { proposedByKind: 'human', proposedBy: 'Carl' }),
];

const result = (over: Partial<BulkProposalResult> = {}): BulkProposalResult => ({
  batch: 'b1',
  action: 'accept',
  requested: 2,
  succeeded: 1,
  failed: 1,
  remaining: 0,
  byStatus: { applicable: 0, not_applicable: 0, deviation: 1 },
  deviationsPendingApproval: 1,
  notice: 'needs approval',
  items: [
    {
      id: '3',
      catalog: 'BSI',
      control: 'A.3',
      status: 'deviation',
      outcome: 'accepted',
      deviationApprovalPending: true,
      error: null,
    },
    {
      id: '9',
      catalog: null,
      control: null,
      status: null,
      outcome: 'failed',
      deviationApprovalPending: false,
      error: { code: 'NOT_FOUND', message: 'Mapping proposal 9 not found', hint: null },
    },
  ],
  ...over,
});

describe('proposal filters and selection (REQ-2.18)', () => {
  it('filters by catalog, proposed status and proposer kind', () => {
    const ids = (f: Parameters<typeof filterProposals>[1]) =>
      filterProposals(ps, f).map((p) => p.id);
    expect(ids(emptyProposalFilter())).toEqual(['1', '2', '3', '4']);
    expect(ids(emptyProposalFilter('BSI'))).toEqual(['3']);
    expect(ids({ ...emptyProposalFilter(), status: 'not_applicable' })).toEqual(['2']);
    expect(ids({ ...emptyProposalFilter('ISO'), kind: 'agent' })).toEqual(['1', '2']);
    expect(isFiltering(emptyProposalFilter())).toBe(false);
    expect(isFiltering({ ...emptyProposalFilter(), kind: 'human' })).toBe(true);
    expect(proposalCatalogs(ps)).toEqual(['BSI', 'ISO']);
  });

  it('"Alle auswählen" selects only the shown proposals and toggles back', () => {
    const shown = filterProposals(ps, emptyProposalFilter('ISO'));
    let sel = toggleAll(new Set(['3']), shown);
    expect([...sel].sort()).toEqual(['1', '2', '3', '4']);
    expect(allState(sel, shown)).toBe('all');
    expect(visibleSelection(sel, shown)).toEqual(['1', '2', '4']);
    // A narrower filter narrows what is decided.
    const agents = filterProposals(ps, { ...emptyProposalFilter('ISO'), kind: 'agent' });
    expect(visibleSelection(sel, agents)).toEqual(['1', '2']);
    sel = toggleOne(sel, '2');
    expect(allState(sel, shown)).toBe('some');
    sel = toggleAll(sel, shown);
    expect(allState(sel, shown)).toBe('all');
    sel = toggleAll(sel, shown);
    expect([...sel]).toEqual(['3']);
    expect(allState(sel, shown)).toBe('none');
    expect(allState(new Set(), [])).toBe('none');
  });

  it('counts per proposed status for the confirm dialog', () => {
    expect(countByProposedStatus(ps, ['1', '3', '4'])).toEqual({
      applicable: 2,
      not_applicable: 0,
      deviation: 1,
    });
  });

  it('review column: requirements, else the justification', () => {
    expect(proposalMappingText(ps[0]!)).toBe('REQ-1.1');
    expect(proposalMappingText(ps[1]!)).toBe('No servers.');
    expect(proposalMappingText(ps[2]!)).toBe('Vendor fix.');
  });
});

describe('bulk results (REQ-2.18)', () => {
  it('splits into chunks of at most 1000 IDs and merges the results', () => {
    const ids = Array.from({ length: 2501 }, (_, i) => String(i));
    expect(chunks(ids).map((c) => c.length)).toEqual([1000, 1000, 501]);
    expect(chunks([])).toEqual([]);
    expect(mergeResults([])).toBeNull();
    const m = mergeResults([result(), result({ batch: 'b2', notice: null })])!;
    expect(m).toMatchObject({
      batch: 'b1',
      requested: 4,
      succeeded: 2,
      failed: 2,
      byStatus: { deviation: 2 },
      deviationsPendingApproval: 2,
      notice: 'needs approval',
    });
    expect(m.items).toHaveLength(4);
    expect(failedItems(m).map((i) => i.error?.code)).toEqual(['NOT_FOUND', 'NOT_FOUND']);
  });

  it('i18n DE/EN for the bulk review', () => {
    expect(complianceDe['compliance.bulk.accept']).toBe('Ausgewählte annehmen');
    expect(complianceDe['compliance.bulk.reject']).toBe('Ausgewählte ablehnen');
    expect(format(complianceDe['compliance.bulk.selectAll'], { n: 12 })).toBe(
      'Alle auswählen (12)',
    );
    expect(complianceEn['compliance.bulk.accept']).toBe('Accept selected');
    expect(format(complianceEn['compliance.bulk.resultAccepted'], { n: 3, total: 4 })).toBe(
      '3 of 4 proposals accepted.',
    );
    expect(complianceDe['compliance.bulk.deviationNote']).toMatch(/Freigabe/);
    expect(complianceEn['compliance.bulk.deviationNote']).toMatch(/approval/);
  });
});
