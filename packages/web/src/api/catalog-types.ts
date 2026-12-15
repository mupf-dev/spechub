/**
 * Phase 7: compliance catalogs at workspace level (docs/contracts/phase7.md, M1 routes in
 * packages/server/src/routes-catalogs.ts). Local copy of the view shapes.
 */
import type { AgentCatalogScope, ChatDecisionsMode, ChatOrigin, RevisionStatus } from './types';

export type WorkspaceRole = 'compliance_manager';
export type CatalogApprovalMode = 'team' | 'solo';
export type CatalogKind = 'external' | 'internal';
export type ActorKind = 'human' | 'agent' | 'system';

/** `GET /api/v1/me`: for humans with workspace roles, for agents with catalog scopes. */
export type WhoAmI = {
  kind: 'human' | 'agent';
  id: string;
  workspaceRoles?: WorkspaceRole[];
  catalogScopes?: AgentCatalogScope[];
};

export type WorkspaceSettingsView = {
  name: string;
  catalogApprovalMode: CatalogApprovalMode;
  catalogRequiredApprovals: number;
  catalogChatDecisions: ChatDecisionsMode;
  /** Second factor required for local accounts (REQ-1.33). */
  mfaRequired: 'off' | 'admins' | 'all';
  version: number;
};
export type WorkspaceSettingsInput = Partial<
  Pick<
    WorkspaceSettingsView,
    'catalogApprovalMode' | 'catalogRequiredApprovals' | 'catalogChatDecisions' | 'mfaRequired'
  >
>;

export type WorkspaceRoleView = {
  userId: string;
  displayName: string;
  email: string | null;
  role: WorkspaceRole;
  grantedAt: string;
};

export type CatalogSource = {
  publisher: string;
  url: string | null;
  edition: string;
  publishedAt: string | null;
  licence: string;
  attribution: string;
  /** Licensed text (ADR-19): templates and template exports carry no control text. */
  textRestricted: boolean;
};

export type CatalogCounts = { groups: number; controls: number; withdrawn: number };

export type CatalogRevisionSummary = {
  catalog: string;
  number: number;
  status: RevisionStatus;
  basedOn: number | null;
  author: string;
  authorKind: ActorKind;
  authorId: string | null;
  note: string | null;
  createdAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  approvedAt: string | null;
  approvedBy: string[];
  counts: CatalogCounts;
  version: number;
};

export type CatalogProp = { name: string; value: string; [k: string]: unknown };
export type CatalogLink = { href: string; rel?: string; text?: string; [k: string]: unknown };

export type CatalogGroup = {
  id: string;
  parentId: string | null;
  class: string | null;
  title: string;
  order: number;
  extra: unknown;
};

export type CatalogControl = {
  id: string;
  groupId: string | null;
  parentControlId: string | null;
  label: string | null;
  class: string | null;
  title: string;
  /** Markdown; parameter insertions stay as `{{ insert: param, id }}`. */
  statement: string;
  guidance: string;
  props: CatalogProp[];
  links: CatalogLink[];
  withdrawn: boolean;
  altId: string | null;
  order: number;
  extra: unknown;
};

export type CatalogAnchorKind = 'catalog' | 'group' | 'control';
export type CatalogAnchor = { kind: CatalogAnchorKind; key: string };

export type CatalogApprovalView = {
  userId: string;
  displayName: string;
  approvedAt: string;
  override: boolean;
  overrideReason: string | null;
  openPoints: { openComments: { id: string; anchor: CatalogAnchor }[] } | null;
  viaChat: ChatOrigin | null;
};

export type CatalogRevisionView = CatalogRevisionSummary & {
  metadata: {
    title?: string;
    version?: string;
    published?: string | null;
    lastModified?: string | null;
    oscalVersion?: string;
    props?: CatalogProp[];
    links?: CatalogLink[];
  };
  oscalExtra: unknown;
  approvals: CatalogApprovalView[];
  requiredApprovals: number;
  approvalMode: CatalogApprovalMode;
  /** Document order; empty with `content=false`. */
  groups: CatalogGroup[];
  controls: CatalogControl[];
};

export type CatalogSummary = {
  key: string;
  title: string;
  description: string;
  kind: CatalogKind;
  source: CatalogSource;
  latestApproved: number | null;
  openDrafts: number;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type CatalogUpdateSource = {
  kind: 'url';
  url: string;
  format: 'oscal-json';
  interval: 'daily' | 'weekly';
  lastCheckedAt: string | null;
  lastStatus: string | null;
};

export type CatalogView = CatalogSummary & {
  updateSource: CatalogUpdateSource | null;
  revisions: CatalogRevisionSummary[];
};

export type CatalogInput = {
  key: string;
  title: string;
  description?: string;
  kind?: CatalogKind;
  source?: Partial<CatalogSource>;
};
export type CatalogUpdate = Partial<Omit<CatalogInput, 'key'>>;

export type CatalogControlFields = {
  label: string | null;
  title: string;
  statement: string;
  guidance: string;
  withdrawn: boolean;
};
export type CatalogGroupFields = { title: string; class: string | null; parentId: string | null };
export type CatalogDiffField = 'label' | 'title' | 'statement' | 'guidance' | 'withdrawn';
export type CatalogControlChange = 'added' | 'removed' | 'changed' | 'renamed';

export type CatalogControlDiff = {
  id: string;
  /** `renamed`: the ID in the older revision. */
  previousId: string | null;
  change: CatalogControlChange;
  fields: CatalogDiffField[];
  before: CatalogControlFields | null;
  after: CatalogControlFields | null;
};
export type CatalogGroupDiff = {
  id: string;
  change: 'added' | 'removed' | 'changed';
  before: CatalogGroupFields | null;
  after: CatalogGroupFields | null;
};

export type CatalogDiff = {
  catalog: string;
  from: number;
  to: number;
  groups: CatalogGroupDiff[];
  controls: CatalogControlDiff[];
  summary: { added: number; removed: number; changed: number; renamed: number };
};

export type ControlView = {
  catalog: string;
  revision: number;
  revisionStatus: RevisionStatus;
  source: CatalogSource;
  control: CatalogControl;
  groups: { id: string; title: string }[];
  parents: { id: string; label: string | null; title: string }[];
  children: string[];
};

export type CatalogCommentView = {
  id: string;
  threadId: string;
  parentId: string | null;
  anchor: CatalogAnchor;
  body: string;
  author: string;
  authorKind: ActorKind;
  authorId: string | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
};

export type CatalogCommentThreadView = {
  id: string;
  catalog: string;
  revision: number;
  anchor: CatalogAnchor;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: string | null;
  comments: CatalogCommentView[];
};

/** Targeted edits of a catalog draft (`catalogEditsSchema` of the core). */
export type CatalogEdit =
  | {
      op: 'set_metadata';
      title?: string;
      version?: string;
      published?: string;
      lastModified?: string;
    }
  | { op: 'add_group'; id: string; parentId?: string | null; class?: string | null; title: string }
  | { op: 'update_group'; id: string; class?: string | null; title?: string }
  | { op: 'remove_group'; id: string }
  | {
      op: 'add_control';
      id: string;
      groupId?: string | null;
      parentControlId?: string | null;
      label?: string | null;
      class?: string | null;
      title: string;
      statement?: string;
      guidance?: string;
      props?: CatalogProp[];
      links?: CatalogLink[];
      withdrawn?: boolean;
      altId?: string | null;
    }
  | {
      op: 'update_control';
      id: string;
      label?: string | null;
      class?: string | null;
      title?: string;
      statement?: string;
      guidance?: string;
      props?: CatalogProp[];
      links?: CatalogLink[];
      withdrawn?: boolean;
      altId?: string | null;
    }
  | { op: 'remove_control'; id: string }
  | {
      op: 'move_control';
      id: string;
      groupId?: string | null;
      parentControlId?: string | null;
      before?: string;
    };

/** `POST /api/v1/catalogs/import/preview`: what an import would create (nothing is written). */
export type CatalogImportPreview = {
  title: string;
  version: string;
  oscalVersion: string;
  published: string | null;
  counts: CatalogCounts;
  /** Free key derived from the title. */
  suggestedKey: string;
  /** Key the import would use. */
  catalog: string;
  /** true: the import adds a draft revision to this existing catalog. */
  exists: boolean;
  sha256: string;
};

/** `POST /api/v1/catalogs/import` (compliance manager); `oscal` as JSON text or value. */
export type CatalogImportInput = { catalog?: string; oscal: unknown; note?: string };

/** `GET /api/v1/catalogs/templates`: templates shipped with SpecHub (REQ-2.9, ADR-19). */
export type CatalogTemplateView = {
  key: string;
  title: string;
  description: string;
  language: string;
  source: CatalogSource;
  /** NOTICE.md of the template (source, licence, attribution). */
  notice: string;
  /** A catalog with the template key exists. */
  installed: boolean;
};

export type CatalogUpdateSourceInput = { url: string; interval: 'daily' | 'weekly' };

/** `POST …/update-source/check`. */
export type CatalogUpdateCheck = {
  catalog: string;
  /** A new draft revision was created. */
  changed: boolean;
  revision?: number;
  status: string;
  summary?: { added: number; removed: number; changed: number; renamed: number };
};

export type CatalogExportFormat = 'oscal' | 'markdown';
