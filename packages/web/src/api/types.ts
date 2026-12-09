/**
 * View shapes as defined in docs/contracts/phase1.md. Kept as a local copy so the web bundle
 * does not depend on server-side packages.
 */
export type ProjectRole = 'admin' | 'maintainer' | 'contributor' | 'reader';
export type RevisionStatus = 'draft' | 'in_review' | 'approved' | 'superseded' | 'rejected';
export type Priority = 'must' | 'should' | 'could';
export type ChangeKind = 'added' | 'removed' | 'changed' | 'unchanged';

export const ROLES: ProjectRole[] = ['admin', 'maintainer', 'contributor', 'reader'];
export const PRIORITIES: Priority[] = ['must', 'should', 'could'];

export type Page<T> = { items: T[]; nextCursor: string | null };

export type Problem = {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  hint?: string;
};

export type Me = {
  id: string;
  displayName: string;
  email: string | null;
  isWorkspaceAdmin?: boolean;
};
export type AuthConfig = { oidc: boolean; devLogin: boolean };

export type UserView = {
  id: string;
  displayName: string;
  email: string | null;
  isWorkspaceAdmin: boolean;
};

export type ProjectView = {
  key: string;
  name: string;
  description: string;
  requiredApprovals: number;
  authorMayApprove: boolean;
  version: number;
  createdAt: string;
  myRole: ProjectRole | null;
};

export type MemberView = {
  userId: string;
  displayName: string;
  email: string | null;
  role: ProjectRole;
};

export type Criterion = { key: string; number: number; text: string };
export type Requirement = {
  key: string;
  number: number;
  priority: Priority;
  text: string;
  criteria: Criterion[];
};

export type SpecContent = {
  context: string;
  goals: string;
  nonGoals: string;
  constraints: string;
  openQuestions: string;
  requirements: Requirement[];
};

export type SpecContentInput = {
  context: string;
  goals: string;
  nonGoals: string;
  constraints: string;
  openQuestions: string;
  requirements: {
    number?: number;
    priority: Priority;
    text: string;
    criteria: { number?: number; text: string }[];
  }[];
};

export type RevisionView = {
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  baseOutdated: boolean;
  approved: boolean;
  author: string;
  authorKind: string;
  createdAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  approvedBy: string[];
  version: number;
};

export type SpecView = {
  key: string;
  number: number;
  title: string;
  owner: string;
  tags: string[];
  archived: boolean;
  version: number;
  revision: RevisionView;
  content: SpecContent;
  latestApprovedRevision: number | null;
};

export type SpecSummary = {
  key: string;
  number: number;
  title: string;
  owner: string;
  tags: string[];
  archived: boolean;
  latestApprovedRevision: number | null;
  latestRevision: number;
  latestStatus: RevisionStatus;
  openDrafts: number;
};

export type RevisionSummary = {
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  author: string;
  createdAt: string;
  approvedAt: string | null;
  version: number;
};

export type SectionDiff = { section: string; change: ChangeKind; before: string; after: string };
export type CriterionDiff = {
  key: string;
  change: ChangeKind;
  before: string | null;
  after: string | null;
};
export type RequirementDiff = {
  key: string;
  change: ChangeKind;
  before: { priority: Priority; text: string } | null;
  after: { priority: Priority; text: string } | null;
  criteria: CriterionDiff[];
};
export type SpecDiff = { sections: SectionDiff[]; requirements: RequirementDiff[] };

/** Text sections in display order; requirements (with nested criteria) follow `nonGoals`. */
export const TEXT_SECTIONS = [
  'context',
  'goals',
  'nonGoals',
  'constraints',
  'openQuestions',
] as const;
export type TextSection = (typeof TEXT_SECTIONS)[number];
