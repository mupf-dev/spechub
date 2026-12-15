/**
 * Phase 7 milestone 2: compliance in projects (SPEC-2 REQ-2.3–2.6, 2.10–2.13, ADR-22, ADR-23).
 * Local copy of the view shapes of packages/core/src/services/compliance.ts and the response
 * schemas in packages/server/src/routes-compliance.ts.
 */
import type { ControlView } from './catalog-types';
import type { Priority } from './types';

export type ApplicabilityStatus = 'applicable' | 'not_applicable' | 'deviation';
export type ApplicabilityScope = 'requirements' | 'project';
export type DeviationState = 'proposed' | 'approved' | 'overdue' | 'closed';
/** Project setting (ADR-23): who approves deviations. */
export type DeviationApproval = 'maintainer' | 'compliance_manager' | 'both';
export type ApproverRole = 'maintainer' | 'compliance_manager' | 'owner';

/** Coverage of one subscribed control (`ControlCoverageStatus` of the core, REQ-2.5). */
export type ControlCoverageStatus =
  | 'unmapped'
  | 'not_applicable'
  | 'project_wide'
  | 'mapped_uncovered'
  | 'covered'
  | 'done'
  | 'evidenced'
  | 'deviation'
  | 'deviation_overdue'
  | 'proposed_deviation';

export type SubscriptionSelection = { all: true } | { groups: string[]; controls: string[] };

export type SubscriptionView = {
  /** `SUB-<catalogKey>` */
  key: string;
  project: string;
  catalog: string;
  catalogTitle: string;
  /** Pinned approved revision (AC-2.3.1). */
  revision: number;
  latestApproved: number | null;
  upgradeAvailable: boolean;
  selection: SubscriptionSelection;
  /** Subscribed controls (selection without withdrawn controls). */
  controlCount: number;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export type ControlFields = {
  label: string | null;
  title: string;
  statement: string;
  guidance: string;
  withdrawn: boolean;
};

/** Why a decision is stale: its control changed in an upgrade, or a mapped requirement changed. */
export type ApplicabilityStaleChange =
  | {
      kind: 'control';
      control: string;
      change: 'changed' | 'removed' | 'renamed';
      previousId: string | null;
      fromRevision: number;
      toRevision: number;
      before: ControlFields | null;
      after: ControlFields | null;
    }
  | {
      kind: 'requirement';
      requirement: string;
      change: 'changed' | 'removed';
      fromRevision: number;
      toRevision: number;
      before: { text: string; priority?: Priority } | null;
      after: { text: string; priority?: Priority } | null;
    };

export type DeviationApprovalView = {
  userId: string;
  label: string;
  roles: ApproverRole[];
  at: string;
};

export type DeviationView = {
  owner: { userId: string; label: string };
  /** `YYYY-MM-DD` */
  deadline: string;
  followUpTask: string | null;
  state: DeviationState;
  approvals: DeviationApprovalView[];
  approvedBy: string[];
  approvedAt: string | null;
  remindedAt: string | null;
};

export type ApplicabilityView = {
  project: string;
  catalog: string;
  control: string;
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  requirements: string[];
  justification: string;
  decision: string | null;
  /** Deviations and closed former deviations. */
  deviation: DeviationView | null;
  stale: boolean;
  staleSince: string | null;
  staleChanges: ApplicabilityStaleChange[];
  updatedBy: string;
  updatedAt: string;
  version: number;
};

export type ProjectControlSummary = {
  catalog: string;
  revision: number;
  id: string;
  label: string | null;
  title: string;
  groupId: string | null;
  /** False for a decision whose control was removed by an upgrade (confirm it). */
  inRevision: boolean;
  status: ControlCoverageStatus;
  stale: boolean;
  applicability: ApplicabilityView | null;
  tasks: string[];
  openProposals: number;
};

/** Body of `PUT …/applicability` and of a mapping proposal. */
export type ApplicabilityInput = {
  status: ApplicabilityStatus;
  scope?: ApplicabilityScope | null;
  requirements?: string[];
  justification?: string;
  decision?: string | null;
  deviation?: { owner: string; deadline: string; followUpTask?: string | null } | null;
};

export type ApplicabilityProposalView = {
  id: string;
  project: string;
  catalog: string;
  control: string;
  proposed: ApplicabilityInput;
  note: string;
  state: 'open' | 'accepted' | 'rejected';
  proposedBy: string;
  proposedByKind: 'human' | 'agent';
  proposedById: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  reason: string | null;
  version: number;
};

/** One proposal of a bulk decision (REQ-2.18). */
export type BulkProposalItem = {
  id: string;
  catalog: string | null;
  control: string | null;
  status: ApplicabilityStatus | null;
  outcome: 'accepted' | 'rejected' | 'failed';
  deviationApprovalPending: boolean;
  error: { code: string; message: string; hint: string | null } | null;
};

/** `POST /projects/:key/compliance/proposals/{accept,reject}` (REQ-2.18). */
export type BulkProposalResult = {
  batch: string;
  action: 'accept' | 'reject';
  requested: number;
  succeeded: number;
  failed: number;
  remaining: number;
  byStatus: Record<ApplicabilityStatus, number>;
  deviationsPendingApproval: number;
  notice: string | null;
  items: BulkProposalItem[];
};

export type CoverageCounts = Record<ControlCoverageStatus, number> & {
  total: number;
  stale: number;
  /** unmapped + mapped_uncovered + deviation_overdue + stale (each control once). */
  gaps: number;
};

export type ComplianceCoverageView = {
  project: string;
  summary: CoverageCounts;
  catalogs: {
    catalog: string;
    title: string;
    revision: number;
    latestApproved: number | null;
    summary: CoverageCounts;
    controls: ProjectControlSummary[];
  }[];
};

export type ProjectControlInfo = {
  key: string;
  subscribedRevision: number;
  subscribed: boolean;
  applicability: ApplicabilityView | null;
  status: ControlCoverageStatus;
  stale: boolean;
  tasks: string[];
  /** Open mapping proposals. */
  proposals: ApplicabilityProposalView[];
};

/** `GET /catalogs/:catalog/controls/:control?project=`: the control plus project info. */
export type ProjectControlView = ControlView & { project?: ProjectControlInfo };

/** Controls on the requirement trace (AC-2.4.2). */
export type ControlTrace = {
  catalog: string;
  revision: number;
  id: string;
  label: string | null;
  title: string;
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  deviationState: DeviationState | null;
  stale: boolean;
};

export type SoaFormat = 'csv' | 'json' | 'markdown' | 'oscal';
