import { queryString, request } from './client';
import type {
  ApplicabilityInput,
  ApplicabilityProposalView,
  ApplicabilityView,
  BulkProposalResult,
  ComplianceCoverageView,
  ProjectControlView,
  SoaFormat,
  SubscriptionSelection,
  SubscriptionView,
} from './compliance-types';
import type { Page } from './types';

/**
 * Compliance in projects (docs/contracts/phase7.md "REST (additions)", routes-compliance.ts):
 * subscriptions, applicability, deviations, mapping proposals, coverage and SoA export.
 */
const enc = encodeURIComponent;
const P = (key: string) => `/api/v1/projects/${enc(key)}`;
const SUB = (key: string, catalog: string) => `${P(key)}/subscriptions/${enc(catalog)}`;
const CTL = (key: string, catalog: string, control: string) =>
  `${P(key)}/controls/${enc(catalog)}/${enc(control)}`;

export const complianceApi = {
  subscriptions: (key: string) =>
    request<Page<SubscriptionView>>(`${P(key)}/subscriptions`).then((p) => p.items),
  subscribe: (
    key: string,
    input: { catalog: string; revision: number; selection?: SubscriptionSelection },
  ) => request<SubscriptionView>(`${P(key)}/subscriptions`, { method: 'POST', body: input }),
  updateSubscription: (key: string, s: SubscriptionView, selection: SubscriptionSelection) =>
    request<SubscriptionView>(SUB(key, s.catalog), {
      method: 'PATCH',
      body: { selection },
      ifMatch: s.version,
    }),
  upgradeSubscription: (key: string, s: SubscriptionView, revision: number) =>
    request<SubscriptionView>(`${SUB(key, s.catalog)}/upgrade`, {
      method: 'POST',
      body: { revision },
      ifMatch: s.version,
    }),
  unsubscribe: (key: string, s: SubscriptionView) =>
    request<void>(SUB(key, s.catalog), { method: 'DELETE', ifMatch: s.version }),

  coverage: (key: string, catalog?: string) =>
    request<ComplianceCoverageView>(`${P(key)}/compliance/coverage${queryString({ catalog })}`),
  /** Control text plus the project's decision, coverage and open proposals. */
  control: (key: string, catalog: string, control: string, revision?: number) =>
    request<ProjectControlView>(
      `/api/v1/catalogs/${enc(catalog)}/controls/${enc(control)}${queryString({ revision, project: key })}`,
    ),
  /** `version` = If-Match of an existing decision; none for the first decision. */
  setApplicability: (
    key: string,
    catalog: string,
    control: string,
    input: ApplicabilityInput,
    version?: number,
  ) =>
    request<ApplicabilityView>(`${CTL(key, catalog, control)}/applicability`, {
      method: 'PUT',
      body: input,
      ...(version !== undefined && { ifMatch: version }),
    }),
  confirm: (key: string, a: Pick<ApplicabilityView, 'catalog' | 'control' | 'version'>) =>
    request<ApplicabilityView>(`${CTL(key, a.catalog, a.control)}/confirm`, {
      method: 'POST',
      ifMatch: a.version,
    }),
  approveDeviation: (key: string, a: Pick<ApplicabilityView, 'catalog' | 'control' | 'version'>) =>
    request<ApplicabilityView>(`${CTL(key, a.catalog, a.control)}/approve-deviation`, {
      method: 'POST',
      ifMatch: a.version,
    }),

  proposals: (
    key: string,
    filter: { state?: 'open' | 'accepted' | 'rejected'; catalog?: string; control?: string } = {},
  ) =>
    request<Page<ApplicabilityProposalView>>(
      `${P(key)}/mapping-proposals${queryString(filter)}`,
    ).then((p) => p.items),
  propose: (
    key: string,
    catalog: string,
    control: string,
    input: ApplicabilityInput & { note?: string },
  ) =>
    request<ApplicabilityProposalView>(`${P(key)}/mapping-proposals`, {
      method: 'POST',
      body: { ...input, catalog, control },
    }),
  acceptProposal: (key: string, id: string) =>
    request<ApplicabilityView>(`${P(key)}/mapping-proposals/${enc(id)}/accept`, {
      method: 'POST',
    }),
  rejectProposal: (key: string, id: string, reason: string) =>
    request<ApplicabilityProposalView>(`${P(key)}/mapping-proposals/${enc(id)}/reject`, {
      method: 'POST',
      body: { reason },
    }),

  /** Bulk decisions on open proposals (REQ-2.18); at most 1000 IDs per call. */
  acceptProposals: (key: string, ids: string[], note?: string) =>
    request<BulkProposalResult>(`${P(key)}/compliance/proposals/accept`, {
      method: 'POST',
      body: { ids, ...(note && { note }) },
    }),
  rejectProposals: (key: string, ids: string[], reason: string) =>
    request<BulkProposalResult>(`${P(key)}/compliance/proposals/reject`, {
      method: 'POST',
      body: { ids, reason },
    }),

  /** Download link of the statement of applicability (cookie GET, `Content-Disposition`). */
  soaUrl: (key: string, format: SoaFormat) => `${P(key)}/compliance/soa?format=${format}`,
};
