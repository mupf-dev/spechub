/**
 * Transport-independent domain shapes shared by services, Markdown format, REST and MCP.
 */
import type { Priority, RevisionStatus } from './db/types.ts';

export type CriterionInput = { number?: number | undefined; text: string };
export type RequirementInput = {
  number?: number | undefined;
  priority: Priority;
  text: string;
  criteria: CriterionInput[];
};

export type SpecContent = {
  context: string;
  goals: string;
  nonGoals: string;
  constraints: string;
  openQuestions: string;
  requirements: RequirementInput[];
};

export type SpecMeta = {
  id: string; // SPEC-<n>
  title: string;
  revision: number;
  status: RevisionStatus;
  owner: string;
  tags: string[];
  basedOn: number | null;
  approvedAt: string | null;
  approvedBy: string[];
};

export type SpecDocument = { meta: SpecMeta; content: SpecContent };

export const SECTION_KEYS = [
  'context',
  'goals',
  'nonGoals',
  'requirements',
  'constraints',
  'openQuestions',
] as const;

export const STATUS_LABEL: Record<RevisionStatus, string> = {
  draft: 'Draft',
  in_review: 'In Review',
  approved: 'Approved',
  superseded: 'Superseded',
  rejected: 'Rejected',
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  must: 'Must',
  should: 'Should',
  could: 'Could',
};

export const specKey = (n: number) => `SPEC-${n}`;
export const reqKey = (spec: number, req: number) => `REQ-${spec}.${req}`;
export const acKey = (spec: number, req: number, ac: number) => `AC-${spec}.${req}.${ac}`;

export function parseSpecKey(key: string): number | null {
  const m = /^SPEC-(\d+)$/.exec(key);
  return m ? Number(m[1]) : null;
}
