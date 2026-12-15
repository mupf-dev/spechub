import type { z } from 'zod';
import type { ServiceContext } from '../context.ts';
import { PRIORITY_LABEL } from '../model.ts';
import { contextTargetSchema } from '../schemas.ts';
import { controlsSectionFor } from './compliance.ts';
import { getDecision, listDecisions, type DecisionView } from './decisions.ts';
import { listExternalRefs, type ExternalRefView } from './external-refs.ts';
import { parseInput } from './input.ts';
import { getTask, getTaskTrace, type TaskView } from './plans.ts';
import { listQuestions, type QuestionView } from './questions.ts';
import { getSpec, type SpecView } from './specs.ts';
import { getProjectWorkingAgreement, workingAgreementSection } from './working-agreement.ts';

/**
 * Context bundle for agents (REQ-1.21, docs/contracts/phase5.md): one Markdown document with
 * everything an agent needs for a task or a spec. Texts come from the latest approved
 * revision (ADR-15); a stale task carries a warning with the changed keys, an explicitly
 * requested unapproved revision a NOT APPROVED marker. Headings and order are fixed; the
 * working agreement (REQ-1.32) comes right after the header, in short form.
 */
export type ContextTarget = z.input<typeof contextTargetSchema>;

export type ContextBundleMeta = {
  spec: string;
  revision: number;
  /** ISO timestamp of the approval; null for revisions that were never approved. */
  approvedAt: string | null;
  stale: boolean;
  generatedAt: string;
  /**
   * Controls in the `## Controls` section as `<CATALOG>/<controlId>` (phase 7); the section
   * and this list exist only when the project subscribes to a catalog.
   */
  controls: string[];
};

export type ContextBundle = { markdown: string; meta: ContextBundleMeta };

type Req = {
  key: string;
  priority: keyof typeof PRIORITY_LABEL;
  text: string;
  removedNote?: string;
};
type Group = { requirement: string; criteria: { key: string; text: string; note?: string }[] };

const NONE = '_None._';
const day = (isoTs: string | null) => (isoTs ? isoTs.slice(0, 10) : '');
const block = (s: string) => (s.trim() === '' ? NONE : s.trim());
const reqOfCriterion = (ac: string) => ac.replace(/^AC-(\d+)\.(\d+)\.\d+$/, 'REQ-$1.$2');

export async function getContextBundle(
  ctx: ServiceContext,
  projectKey: string,
  target: ContextTarget,
  opts: { now?: Date } = {},
): Promise<ContextBundle> {
  const t = parseInput(contextTargetSchema, target);
  const generatedAt = (opts.now ?? new Date()).toISOString();
  return 'task' in t
    ? taskBundle(ctx, projectKey, t.task, generatedAt)
    : specBundle(ctx, projectKey, t.spec, t.revision, generatedAt);
}

async function taskBundle(
  ctx: ServiceContext,
  projectKey: string,
  taskKey: string,
  generatedAt: string,
): Promise<ContextBundle> {
  const trace = await getTaskTrace(ctx, projectKey, taskKey);
  const task = trace.task;
  const spec = await getSpec(ctx, projectKey, task.spec, { revision: trace.revision });

  const requirements: Req[] = trace.requirements.map((r) => ({
    key: r.key,
    priority: r.priority,
    text: r.text,
    ...(r.removed && {
      removedNote: `removed after revision ${r.revision}; text from revision ${r.revision}`,
    }),
  }));
  const groups = new Map<string, Group>();
  const group = (req: string) => {
    let g = groups.get(req);
    if (!g) groups.set(req, (g = { requirement: req, criteria: [] }));
    return g;
  };
  for (const r of trace.requirements) {
    for (const c of r.criteria) group(r.key).criteria.push({ key: c.key, text: c.text });
  }
  for (const c of trace.criteria) {
    const g = group(reqOfCriterion(c.key));
    if (g.criteria.some((x) => x.key === c.key)) continue;
    g.criteria.push({
      key: c.key,
      text: c.text,
      ...(c.removed && { note: `removed after revision ${c.revision}` }),
    });
  }

  const related = new Set<string>([
    ...task.requirements,
    ...task.criteria,
    ...[...groups.values()].flatMap((g) => g.criteria.map((c) => c.key)),
  ]);
  const linkedKeys = trace.decisions.filter((d) => d.status === 'accepted').map((d) => d.key);
  const decisions = await decisionsFor(ctx, projectKey, linkedKeys);

  const [taskQuestions, specQuestions] = await Promise.all([
    listQuestions(ctx, projectKey, { task: task.key, status: 'answered' }),
    listQuestions(ctx, projectKey, { spec: task.spec, status: 'answered' }),
  ]);
  const questions = [
    ...taskQuestions,
    ...specQuestions.filter((q) => q.anchor !== null && related.has(q.anchor.key)),
  ];
  const refs = [
    ...(await listExternalRefs(ctx, projectKey, { spec: task.spec })),
    ...(await listExternalRefs(ctx, projectKey, { task: task.key })),
  ];
  const deps = await Promise.all(task.dependsOn.map((k) => getTask(ctx, projectKey, k)));

  const controls = await controlsSectionFor(ctx, projectKey, [
    ...new Set([...task.requirements, ...task.criteria.map(reqOfCriterion)]),
  ]);
  const agreement = await getProjectWorkingAgreement(ctx, projectKey);
  const header = headerLines(task.key, spec, projectKey, generatedAt);
  if (task.stale) header.push(staleLine(task, spec.revision.number));
  const md = [
    ...header,
    '',
    ...workingAgreementSection(agreement, projectKey),
    ...taskSection(task, deps),
    ...requirementSection(requirements),
    ...criteriaSection([...groups.values()]),
    ...specSections(spec),
    ...decisionSection(decisions),
    ...controls.lines,
    ...questionSection(questions),
    ...referenceSection(refs),
  ];
  return {
    markdown: finish(md),
    meta: {
      spec: spec.key,
      revision: spec.revision.number,
      approvedAt: spec.revision.approvedAt,
      stale: task.stale,
      generatedAt,
      controls: controls.keys,
    },
  };
}

async function specBundle(
  ctx: ServiceContext,
  projectKey: string,
  specKey: string,
  revision: number | undefined,
  generatedAt: string,
): Promise<ContextBundle> {
  const spec = await getSpec(ctx, projectKey, specKey, { revision: revision ?? 'approved' });
  const requirements: Req[] = spec.content.requirements.map((r) => ({
    key: r.key,
    priority: r.priority,
    text: r.text,
  }));
  const groups: Group[] = spec.content.requirements
    .filter((r) => r.criteria.length > 0)
    .map((r) => ({
      requirement: r.key,
      criteria: r.criteria.map((c) => ({ key: c.key, text: c.text })),
    }));
  const linked = await listDecisions(ctx, projectKey, { spec: spec.key, status: ['accepted'] });
  const decisions = await decisionsFor(
    ctx,
    projectKey,
    linked.map((d) => d.key),
  );
  const questions = await listQuestions(ctx, projectKey, { spec: spec.key, status: 'answered' });
  const refs = await listExternalRefs(ctx, projectKey, { spec: spec.key });
  const controls = await controlsSectionFor(
    ctx,
    projectKey,
    spec.content.requirements.map((r) => r.key),
  );

  const agreement = await getProjectWorkingAgreement(ctx, projectKey);
  const md = [
    ...headerLines(spec.key, spec, projectKey, generatedAt),
    '',
    ...workingAgreementSection(agreement, projectKey),
    ...requirementSection(requirements),
    ...criteriaSection(groups),
    ...specSections(spec),
    ...decisionSection(decisions),
    ...controls.lines,
    ...questionSection(questions),
    ...referenceSection(refs),
  ];
  return {
    markdown: finish(md),
    meta: {
      spec: spec.key,
      revision: spec.revision.number,
      approvedAt: spec.revision.approvedAt,
      stale: false,
      generatedAt,
      controls: controls.keys,
    },
  };
}

/** Accepted decisions linked to the target (in key order), then accepted project-wide ones. */
async function decisionsFor(
  ctx: ServiceContext,
  projectKey: string,
  linkedKeys: string[],
): Promise<DecisionView[]> {
  const projectWide = await listDecisions(ctx, projectKey, {
    status: ['accepted'],
    scope: 'project',
  });
  const byNumber = (a: string, b: string) => Number(a.slice(4)) - Number(b.slice(4));
  const linked = [...new Set(linkedKeys)].sort(byNumber);
  const rest = projectWide
    .map((d) => d.key)
    .filter((k) => !linked.includes(k))
    .sort(byNumber);
  const out: DecisionView[] = [];
  for (const k of [...linked, ...rest]) out.push(await getDecision(ctx, projectKey, k));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rendering

function headerLines(title: string, spec: SpecView, projectKey: string, generatedAt: string) {
  const rev = spec.revision;
  const approved = rev.approvedAt
    ? `approved ${day(rev.approvedAt)}`
    : `not approved, status ${rev.status}`;
  const lines = [
    `# Context bundle – ${title}`,
    `> Spec ${spec.key} · revision ${rev.number} (${approved}) · project ${projectKey} · generated ${generatedAt}`,
  ];
  if (rev.status !== 'approved' && rev.status !== 'superseded') {
    lines.push(
      `> ⚠ NOT APPROVED: revision ${rev.number} is ${rev.status}. Its content may still change or be rejected; do not implement it as binding.`,
    );
  }
  return lines;
}

function staleLine(task: TaskView, latest: number): string {
  const changes = task.staleChanges.map((c) => `${c.key} ${c.change}`).join(', ');
  return (
    `> ⚠ STALE: the approved spec changed after this task was planned (revision ${task.revision} → ${latest}): ` +
    `${changes || 'linked requirements changed'}. The texts below are from revision ${latest}. ` +
    'Rebase the task or ask a human before continuing.'
  );
}

function taskSection(task: TaskView, deps: TaskView[]): string[] {
  const assignee = task.assignee ? `${task.assignee.label} (${task.assignee.kind})` : 'unassigned';
  const out = [
    '## Task',
    '',
    `- Key: ${task.key}`,
    `- Title: ${task.title}`,
    `- Status: ${task.status}`,
    `- Assignee: ${assignee}`,
    `- Plan: ${task.plan} (spec ${task.spec}, revision ${task.revision})`,
    '',
    '### Description',
    '',
    block(task.description),
    '',
    '### Notes',
    '',
    block(task.notes),
    '',
    '### Dependencies',
    '',
  ];
  if (deps.length === 0) out.push(NONE);
  for (const d of deps) out.push(`- ${d.key} – ${d.title} – ${d.status}`);
  out.push('', '### Evidence', '');
  if (task.evidence.length === 0) out.push(NONE);
  for (const e of task.evidence) out.push(`- ${e.type}: ${e.url}${e.label ? ` (${e.label})` : ''}`);
  out.push('');
  return out;
}

function requirementSection(reqs: Req[]): string[] {
  const out = ['## Requirements', ''];
  if (reqs.length === 0) out.push(NONE, '');
  for (const r of reqs) {
    const note = r.removedNote ? ` – REMOVED (${r.removedNote})` : '';
    out.push(`### ${r.key} (${PRIORITY_LABEL[r.priority]})${note}`, '', block(r.text), '');
  }
  return out;
}

function criteriaSection(groups: Group[]): string[] {
  const out = ['## Acceptance criteria', ''];
  const nonEmpty = groups.filter((g) => g.criteria.length > 0);
  if (nonEmpty.length === 0) out.push(NONE, '');
  for (const g of nonEmpty) {
    out.push(`### ${g.requirement}`, '');
    for (const c of g.criteria) {
      out.push(`#### ${c.key}${c.note ? ` – REMOVED (${c.note})` : ''}`, '', block(c.text), '');
    }
  }
  return out;
}

function specSections(spec: SpecView): string[] {
  return [
    '## Context and problem',
    '',
    block(spec.content.context),
    '',
    '## Non-goals',
    '',
    block(spec.content.nonGoals),
    '',
    '## Constraints',
    '',
    block(spec.content.constraints),
    '',
  ];
}

function decisionSection(decisions: DecisionView[]): string[] {
  const out = ['## Decisions', ''];
  if (decisions.length === 0) out.push(NONE, '');
  for (const d of decisions) {
    const links = [...d.specs, ...d.requirements];
    out.push(
      `### ${d.key} – ${d.title}`,
      '',
      `Scope: ${d.scope}${links.length ? ` · links: ${links.join(', ')}` : ''} · accepted ${day(d.decidedAt)}`,
      '',
      '#### Decision',
      '',
      block(d.decision),
      '',
      '#### Consequences',
      '',
      block(d.consequences),
      '',
    );
  }
  return out;
}

function questionSection(questions: QuestionView[]): string[] {
  const out = ['## Answered questions', ''];
  if (questions.length === 0) out.push(NONE, '');
  for (const q of questions) {
    const on = q.task ?? `${q.spec ?? ''}${q.anchor ? ` · ${q.anchor.key}` : ''}`;
    out.push(
      `### Question on ${on}`,
      '',
      `Asked by ${q.askedBy} on ${day(q.askedAt)}:`,
      '',
      block(q.text),
      '',
      `Answer by ${q.answeredBy ?? 'unknown'} on ${day(q.answeredAt)}:`,
      '',
      block(q.answer ?? ''),
      '',
    );
  }
  return out;
}

function referenceSection(refs: ExternalRefView[]): string[] {
  const out = ['## References', ''];
  if (refs.length === 0) out.push(NONE);
  for (const r of refs) {
    out.push(`- ${r.system} ${r.type}: ${r.url}${r.externalId ? ` (${r.externalId})` : ''}`);
  }
  return out;
}

function finish(lines: string[]): string {
  return `${lines.join('\n').trimEnd()}\n`;
}
