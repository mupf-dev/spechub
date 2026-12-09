import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import { appendAudit } from '../audit.ts';
import {
  checkVersion,
  humanOnlyFor,
  inTransaction,
  membershipOf,
  projectFor,
  type ServiceContext,
} from '../context.ts';
import type { Db } from '../db/index.ts';
import type { ChatOriginJson, Database, DecisionRow, ProjectRow } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import {
  normalizeBlock,
  parseDecision,
  renderDecision,
  type DecisionDocument,
  type DecisionOption,
  type DecisionOrigin,
  type DecisionStatus,
} from '../markdown/index.ts';
import { parseSpecKey } from '../model.ts';
import { assertCan, type Permission } from '../permissions.ts';
import { decisionInputSchema, decisionLinksSchema } from '../schemas.ts';
import { iso, isUniqueViolation, parseInput } from './input.ts';
import { slugify } from './specs.ts';

export type DecisionScope = 'project' | 'spec';

export type DecisionInput = z.input<typeof decisionInputSchema>;
export type DecisionLinks = { specs: string[]; requirements: string[] };

export type DecisionView = {
  key: string;
  number: number;
  title: string;
  scope: DecisionScope;
  context: string;
  options: DecisionOption[];
  decision: string;
  consequences: string;
  specs: string[];
  requirements: string[];
  originTask: string | null;
  status: DecisionStatus;
  decider: string | null;
  decidedAt: string | null;
  date: string;
  origin: DecisionOrigin;
  supersedes: string | null;
  supersededBy: string | null;
  version: number;
  createdAt: string;
  rejectionReason: string | null;
  /** Set when accepted/rejected from a chat with an agent (REQ-1.29, ADR-21). */
  decidedViaChat: ChatOriginJson | null;
};

export type DecisionSummary = {
  key: string;
  number: number;
  title: string;
  status: DecisionStatus;
  scope: DecisionScope;
  date: string;
  specs: string[];
  requirements: string[];
  origin: DecisionOrigin;
  /**
   * Plain-text excerpt of the "Decision" section: its first paragraph (or first list item),
   * Markdown stripped, at most 280 characters (`…` when cut). Empty when there is no text.
   */
  excerpt: string;
};

export type DecisionFilter = {
  status?: DecisionStatus[];
  spec?: string;
  requirement?: string;
  scope?: DecisionScope;
};

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const DECISION_STATUSES: readonly DecisionStatus[] = [
  'proposed',
  'accepted',
  'rejected',
  'superseded',
];

export const decisionKey = (n: number) => `ADR-${n}`;

export function parseDecisionKey(key: string): number | null {
  const m = /^ADR-([1-9]\d*)$/.exec(key);
  return m ? Number(m[1]) : null;
}

const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------
// Views

function originOf(d: DecisionRow): DecisionOrigin {
  return { kind: d.origin_kind, actor: d.origin_actor, task: d.origin_task };
}

export function toDecisionView(d: DecisionRow): DecisionView {
  return {
    key: decisionKey(d.number),
    number: d.number,
    title: d.title,
    scope: d.scope,
    context: d.context,
    options: d.options.map((o) => ({
      name: o.name,
      description: o.description,
      pros: o.pros,
      cons: o.cons,
    })),
    decision: d.decision,
    consequences: d.consequences,
    specs: d.specs,
    requirements: d.requirements,
    originTask: d.origin_task,
    status: d.status,
    decider: d.decider_label,
    decidedAt: iso(d.decided_at),
    date: d.decision_date,
    origin: originOf(d),
    supersedes: d.supersedes === null ? null : decisionKey(d.supersedes),
    supersededBy: d.superseded_by === null ? null : decisionKey(d.superseded_by),
    version: d.version,
    createdAt: d.created_at.toISOString(),
    rejectionReason: d.rejection_reason,
    decidedViaChat: d.decided_via_chat ?? null,
  };
}

export function toDecisionSummary(d: DecisionRow): DecisionSummary {
  return {
    key: decisionKey(d.number),
    number: d.number,
    title: d.title,
    status: d.status,
    scope: d.scope,
    date: d.decision_date,
    specs: d.specs,
    requirements: d.requirements,
    origin: originOf(d),
    excerpt: decisionExcerpt(d.decision),
  };
}

export const EXCERPT_MAX = 280;

/** Inline Markdown → plain text (links/images keep their text, emphasis and code marks go). */
function stripInline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1');
}

const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/;

/**
 * Plain-text excerpt of a decision text (B1, docs/ux/traceability-ux.md): the first paragraph,
 * or the first item of a list when the first block is a list. Headings, fenced code, block
 * quote marks and tables are skipped or stripped; cut at a word boundary with `…`.
 */
export function decisionExcerpt(markdown: string, max = EXCERPT_MAX): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const block: string[] = [];
  let fence: string | null = null;
  let list = false;
  for (const raw of lines) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      if (block.length) break;
      fence = f[1]!;
      continue;
    }
    const line = raw.replace(/^\s{0,3}>\s?/, '');
    if (line.trim() === '') {
      if (block.length) break;
      continue;
    }
    if (/^\s{0,3}#{1,6}(\s|$)/.test(line) || /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      if (block.length) break;
      continue;
    }
    if (/^\s*\|/.test(line) || /^\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) {
      if (block.length) break;
      continue;
    }
    if (LIST_ITEM.test(line)) {
      if (block.length && list) break; // next item: the excerpt is the first item only
      if (block.length) break;
      list = true;
      block.push(line.replace(LIST_ITEM, ''));
      continue;
    }
    block.push(line.trim());
  }
  const text = stripInline(block.join(' ')).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–]+$/, '')}…`;
}

function toDocument(v: DecisionView): DecisionDocument {
  return {
    id: v.key,
    title: v.title,
    status: v.status,
    scope: v.scope,
    specs: v.specs,
    requirements: v.requirements,
    decider: v.decider,
    date: v.date,
    origin: v.origin,
    supersedes: v.supersedes,
    supersededBy: v.supersededBy,
    context: v.context,
    options: v.options,
    decision: v.decision,
    consequences: v.consequences,
  };
}

// ---------------------------------------------------------------------------------------------
// Loading and guards

export async function loadDecision(
  db: Exec,
  project: ProjectRow,
  key: string,
  lock = false,
): Promise<DecisionRow> {
  const n = parseDecisionKey(key);
  if (n === null) throw new DomainError('NOT_FOUND', `Decision ${key} not found`);
  const row = await db
    .selectFrom('decisions')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('number', '=', n)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `Decision ${key} not found`);
  return row;
}

function assertProposed(d: DecisionRow, action: string): void {
  if (d.status === 'proposed') return;
  const key = decisionKey(d.number);
  throw new DomainError(
    'INVALID_TRANSITION',
    `Cannot ${action} ${key}: status is ${d.status}, expected proposed.`,
    {
      hint:
        d.status === 'accepted'
          ? `Propose a new decision and accept it as superseding ${key}.`
          : 'Propose a new decision instead.',
    },
  );
}

/** Agents may only change decisions they proposed themselves (ADR-8). */
function assertAgentOwns(ctx: ServiceContext, d: DecisionRow): void {
  if (ctx.actor.kind === 'agent' && d.origin_agent_id !== ctx.actor.agentId) {
    throw new DomainError('FORBIDDEN', `${decisionKey(d.number)} was not proposed by this agent.`, {
      hint: 'Agents may only change their own proposals. Propose a new decision instead.',
    });
  }
}

function humanDecisionRequired(): DomainError {
  return new DomainError(
    'HUMAN_APPROVAL_REQUIRED',
    'Accepting or rejecting a decision requires a human.',
    {
      hint: 'A human maintainer must accept it; leave a comment or question instead.',
    },
  );
}

async function assertPermission(ctx: ServiceContext, project: ProjectRow, perm: Permission) {
  const m = await membershipOf(ctx.db, ctx.actor, project.id);
  const wsAdmin = ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin;
  assertCan(ctx.actor, perm, m, wsAdmin);
}

/**
 * Links must point to existing specs of the project; a requirement link is valid if the
 * REQ ID exists in any revision of its spec. Scope `spec` needs at least one linked spec.
 */
async function validateLinks(
  db: Exec,
  project: ProjectRow,
  scope: DecisionScope,
  links: DecisionLinks,
): Promise<void> {
  const dup = (list: string[]) => list.find((k, i) => list.indexOf(k) !== i);
  const d = dup(links.specs) ?? dup(links.requirements);
  if (d) throw validation(`${d} is linked more than once.`);
  if (scope === 'spec' && links.specs.length === 0) {
    throw validation('A decision with scope "spec" must link at least one spec.', {
      issues: [{ path: 'specs', message: 'At least one spec is required for scope "spec"' }],
    });
  }
  const specNos = links.specs.map((k) => parseSpecKey(k)!);
  if (specNos.length) {
    const found = await db
      .selectFrom('specs')
      .select('number')
      .where('project_id', '=', project.id)
      .where('number', 'in', specNos)
      .execute();
    const have = new Set(found.map((r) => r.number));
    const missing = links.specs.find((_, i) => !have.has(specNos[i]!));
    if (missing) throw validation(`${missing} does not exist in project ${project.key}.`);
  }
  if (links.requirements.length) {
    const wanted = links.requirements.map((k) => {
      const m = /^REQ-(\d+)\.(\d+)$/.exec(k)!;
      return { key: k, spec: Number(m[1]), req: Number(m[2]) };
    });
    const rows = await db
      .selectFrom('requirements as q')
      .innerJoin('spec_revisions as r', 'r.id', 'q.revision_id')
      .innerJoin('specs as s', 's.id', 'r.spec_id')
      .select(['s.number as spec', 'q.number as req'])
      .distinct()
      .where('s.project_id', '=', project.id)
      .where(
        's.number',
        'in',
        wanted.map((w) => w.spec),
      )
      .execute();
    const have = new Set(rows.map((r) => `${r.spec}.${r.req}`));
    const missing = wanted.find((w) => !have.has(`${w.spec}.${w.req}`));
    if (missing) {
      throw validation(
        `${missing.key} does not exist in any revision of SPEC-${missing.spec} in project ${project.key}.`,
      );
    }
  }
}

type ParsedInput = z.output<typeof decisionInputSchema>;

function normalizeInput(i: ParsedInput) {
  return {
    title: i.title,
    scope: i.scope,
    context: normalizeBlock(i.context),
    options: i.options.map((o) => ({
      name: o.name,
      description: normalizeBlock(o.description),
      pros: o.pros.map(normalizeBlock),
      cons: o.cons.map(normalizeBlock),
    })),
    decision: normalizeBlock(i.decision),
    consequences: normalizeBlock(i.consequences),
    specs: i.specs,
    requirements: i.requirements,
  };
}

async function audit(
  ctx: ServiceContext,
  trx: Trx,
  project: ProjectRow,
  action: string,
  number: number,
  before: unknown,
  after: unknown,
): Promise<void> {
  await appendAudit(trx, ctx.actor, {
    projectId: project.id,
    action,
    objectType: 'decision',
    objectId: `${project.key}/${decisionKey(number)}`,
    before,
    after,
    requestId: ctx.requestId,
  });
}

// ---------------------------------------------------------------------------------------------
// Reading

export async function listDecisions(
  ctx: ServiceContext,
  projectKey: string,
  filter: DecisionFilter = {},
): Promise<DecisionSummary[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  for (const s of filter.status ?? []) {
    if (!DECISION_STATUSES.includes(s)) throw validation(`Unknown decision status "${s}".`);
  }
  const specNo = filter.spec === undefined ? undefined : parseSpecKey(filter.spec);
  if (specNo === null) throw validation(`Invalid spec key "${filter.spec}".`);
  const rows = await ctx.db
    .selectFrom('decisions')
    .selectAll()
    .where('project_id', '=', project.id)
    .$if(!!filter.status?.length, (q) => q.where('status', 'in', filter.status!))
    .$if(filter.scope !== undefined, (q) => q.where('scope', '=', filter.scope!))
    .$if(filter.requirement !== undefined, (q) =>
      q.where(sql<boolean>`requirements @> array[${filter.requirement!}]::text[]`),
    )
    .$if(specNo !== undefined, (q) =>
      q.where(
        sql<boolean>`(specs @> array[${filter.spec!}]::text[] or exists (select 1 from unnest(requirements) as l(k) where l.k like ${`REQ-${specNo}.%`}))`,
      ),
    )
    .orderBy('number')
    .execute();
  return rows.map(toDecisionSummary);
}

export async function getDecision(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
): Promise<DecisionView> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  return toDecisionView(await loadDecision(ctx.db, project, adrKey));
}

// ---------------------------------------------------------------------------------------------
// Writing

/** Contributors and `propose` agents propose; the origin is taken from the actor. */
export async function proposeDecision(
  ctx: ServiceContext,
  projectKey: string,
  input: DecisionInput,
): Promise<DecisionView> {
  const parsed = parseInput(decisionInputSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'decision.propose');
    const view = await insertProposedDecision(ctx, trx, project, parsed);
    await audit(ctx, trx, project, 'decision.proposed', view.number, undefined, view);
    return view;
  });
}

/**
 * Validates and inserts a proposed decision with the origin taken from the actor (no audit
 * entry; the caller writes it). Permission checks are the caller's.
 */
export async function insertProposedDecision(
  ctx: ServiceContext,
  trx: Trx,
  project: ProjectRow,
  parsed: z.output<typeof decisionInputSchema>,
): Promise<DecisionView> {
  const data = normalizeInput(parsed);
  const a = ctx.actor;
  await validateLinks(trx, project, data.scope, data);
  const counter = await trx
    .insertInto('project_counters')
    .values({ project_id: project.id, kind: 'adr', value: 1 })
    .onConflict((oc) =>
      oc.columns(['project_id', 'kind']).doUpdateSet({ value: sql`project_counters.value + 1` }),
    )
    .returning('value')
    .executeTakeFirstOrThrow();
  const row = await trx
    .insertInto('decisions')
    .values({
      project_id: project.id,
      number: counter.value,
      status: 'proposed',
      ...data,
      options: JSON.stringify(data.options),
      decision_date: today(),
      origin_kind: a.kind,
      origin_actor: a.displayName,
      origin_task: parsed.originTask ?? null,
      origin_user_id: a.kind === 'human' ? a.userId : null,
      origin_agent_id: a.kind === 'agent' ? a.agentId : null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toDecisionView(row);
}

/** Replaces the content of a proposed decision. The origin stays unchanged. */
export async function updateDecision(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
  input: DecisionInput,
  expectedVersion: number | undefined,
): Promise<DecisionView> {
  const data = normalizeInput(parseInput(decisionInputSchema, input));
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'decision.edit');
    const before = await loadDecision(trx, project, adrKey, true);
    assertProposed(before, 'edit');
    assertAgentOwns(ctx, before);
    checkVersion(before.version, expectedVersion, decisionKey(before.number));
    await validateLinks(trx, project, data.scope, data);
    const after = await trx
      .updateTable('decisions')
      .set({
        ...data,
        options: JSON.stringify(data.options),
        version: before.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toDecisionView(after);
    await audit(ctx, trx, project, 'decision.updated', after.number, toDecisionView(before), view);
    return view;
  });
}

/**
 * Human maintainers accept a proposed decision. With `supersedes` the named accepted
 * decision becomes superseded by this one in the same transaction (AC-1.7.1); the single
 * audit entry is then `decision.superseded` and records both decisions.
 */
export async function acceptDecision(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
  expectedVersion: number | undefined,
  opts: { supersedes?: string | null | undefined } = {},
): Promise<DecisionView> {
  const actor = ctx.actor;
  if (actor.kind !== 'human') throw await humanOnlyFor(ctx, projectKey, humanDecisionRequired());
  const supersedes = opts.supersedes ?? undefined;
  if (supersedes !== undefined && parseDecisionKey(supersedes) === null) {
    throw validation(`supersedes: "${supersedes}" is not a decision key (ADR-<n>).`);
  }
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'decision.decide');
    const before = await loadDecision(trx, project, adrKey, true);
    assertProposed(before, 'accept');
    checkVersion(before.version, expectedVersion, decisionKey(before.number));
    let old: DecisionRow | undefined;
    let oldAfter: DecisionRow | undefined;
    if (supersedes !== undefined) {
      if (parseDecisionKey(supersedes) === before.number)
        throw validation('A decision cannot supersede itself.');
      old = await loadDecision(trx, project, supersedes, true);
      if (old.status !== 'accepted') {
        throw new DomainError(
          'INVALID_TRANSITION',
          `${supersedes} is ${old.status}; only an accepted decision can be superseded.`,
        );
      }
      oldAfter = await trx
        .updateTable('decisions')
        .set({
          status: 'superseded',
          superseded_by: before.number,
          version: old.version + 1,
          updated_at: new Date(),
        })
        .where('id', '=', old.id)
        .returningAll()
        .executeTakeFirstOrThrow();
    }
    const now = new Date();
    const after = await trx
      .updateTable('decisions')
      .set({
        status: 'accepted',
        decider_label: actor.displayName,
        decider_user_id: actor.userId,
        decided_at: now,
        decision_date: now.toISOString().slice(0, 10),
        supersedes: old ? old.number : null,
        decided_via_chat: actor.onBehalf ? JSON.stringify(actor.onBehalf) : null,
        version: before.version + 1,
        updated_at: now,
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toDecisionView(after);
    if (old && oldAfter) {
      await audit(
        ctx,
        trx,
        project,
        'decision.superseded',
        after.number,
        { decision: toDecisionView(before), superseded: toDecisionView(old) },
        { decision: view, superseded: toDecisionView(oldAfter) },
      );
    } else {
      await audit(
        ctx,
        trx,
        project,
        'decision.accepted',
        after.number,
        toDecisionView(before),
        view,
      );
    }
    return view;
  });
}

export async function rejectDecision(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
  expectedVersion: number | undefined,
  reason?: string | null,
): Promise<DecisionView> {
  const actor = ctx.actor;
  if (actor.kind !== 'human') throw await humanOnlyFor(ctx, projectKey, humanDecisionRequired());
  const why =
    reason === undefined || reason === null ? null : normalizeBlock(reason.trim()) || null;
  if (why !== null && why.length > 5000) throw validation('reason: at most 5000 characters.');
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'decision.decide');
    const before = await loadDecision(trx, project, adrKey, true);
    assertProposed(before, 'reject');
    checkVersion(before.version, expectedVersion, decisionKey(before.number));
    const now = new Date();
    const after = await trx
      .updateTable('decisions')
      .set({
        status: 'rejected',
        decider_label: actor.displayName,
        decider_user_id: actor.userId,
        decided_at: now,
        decision_date: now.toISOString().slice(0, 10),
        rejection_reason: why,
        decided_via_chat: actor.onBehalf ? JSON.stringify(actor.onBehalf) : null,
        version: before.version + 1,
        updated_at: now,
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toDecisionView(after);
    await audit(ctx, trx, project, 'decision.rejected', after.number, toDecisionView(before), view);
    return view;
  });
}

/**
 * Replaces the spec and requirement links. Proposed decisions: like editing. Accepted
 * decisions: maintainers may complete the traceability later (audited). Others: frozen.
 */
export async function setDecisionLinks(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
  links: DecisionLinks,
  expectedVersion: number | undefined,
): Promise<DecisionView> {
  const data = parseInput(decisionLinksSchema, links);
  return ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const project = await projectFor(tctx, projectKey, 'project.read');
    const before = await loadDecision(trx, project, adrKey, true);
    if (before.status === 'proposed') {
      await assertPermission(tctx, project, 'decision.edit');
      assertAgentOwns(ctx, before);
    } else if (before.status === 'accepted') {
      await assertPermission(tctx, project, 'decision.relink');
    } else {
      throw new DomainError(
        'INVALID_TRANSITION',
        `${decisionKey(before.number)} is ${before.status}; its links can no longer be changed.`,
      );
    }
    checkVersion(before.version, expectedVersion, decisionKey(before.number));
    await validateLinks(trx, project, before.scope, data);
    const after = await trx
      .updateTable('decisions')
      .set({
        specs: data.specs,
        requirements: data.requirements,
        version: before.version + 1,
        updated_at: new Date(),
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toDecisionView(after);
    await audit(
      ctx,
      trx,
      project,
      'decision.links_set',
      after.number,
      { specs: before.specs, requirements: before.requirements, version: before.version },
      { specs: after.specs, requirements: after.requirements, version: after.version },
    );
    return view;
  });
}

// ---------------------------------------------------------------------------------------------
// Markdown export / import (ADR-1)

export async function exportDecision(
  ctx: ServiceContext,
  projectKey: string,
  adrKey: string,
): Promise<{ filename: string; markdown: string }> {
  const view = await getDecision(ctx, projectKey, adrKey);
  const slug = slugify(view.title);
  return {
    filename: `${view.key}-${slug === 'spec' && !/spec/i.test(view.title) ? 'decision' : slug}.md`,
    markdown: renderDecision(toDocument(view)),
  };
}

/**
 * Imports one ADR file as a new decision: keeps number (CONFLICT if taken), status,
 * decider, date, origin and supersede references. Human maintainers and admins only.
 */
export async function importDecision(
  ctx: ServiceContext,
  projectKey: string,
  markdown: string,
): Promise<DecisionView> {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Only humans can import decisions.', {
      hint: 'Propose the decision instead.',
    });
  }
  const doc = parseDecision(markdown);
  parseInput(decisionInputSchema, {
    title: doc.title,
    scope: doc.scope,
    context: doc.context,
    options: doc.options,
    decision: doc.decision,
    consequences: doc.consequences,
    specs: doc.specs,
    requirements: doc.requirements,
  });
  const number = parseDecisionKey(doc.id);
  if (number === null) throw validation(`Invalid decision id ${doc.id}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(doc.date) || Number.isNaN(Date.parse(`${doc.date}T00:00:00Z`)))
    throw validation(`date "${doc.date}" must be a date (YYYY-MM-DD).`);
  const ref = (v: string | null, field: string): number | null => {
    if (v === null) return null;
    const n = parseDecisionKey(v);
    if (n === null) throw validation(`${field}: "${v}" is not a decision key (ADR-<n>).`);
    return n;
  };
  const supersedes = ref(doc.supersedes, 'supersedes');
  const supersededBy = ref(doc.supersededBy, 'superseded_by');
  if (doc.origin.actor === '') throw validation('origin.actor is required.');
  try {
    return await ctx.db.transaction().execute(async (trx) => {
      const project = await projectFor({ ...ctx, db: trx }, projectKey, 'decision.import');
      const taken = await trx
        .selectFrom('decisions')
        .select('id')
        .where('project_id', '=', project.id)
        .where('number', '=', number)
        .executeTakeFirst();
      if (taken) throw conflictTaken(doc.id, project.key);
      await validateLinks(trx, project, doc.scope, doc);
      await trx
        .insertInto('project_counters')
        .values({ project_id: project.id, kind: 'adr', value: number })
        .onConflict((oc) =>
          oc
            .columns(['project_id', 'kind'])
            .doUpdateSet({ value: sql`greatest(project_counters.value, excluded.value)` }),
        )
        .execute();
      const row = await trx
        .insertInto('decisions')
        .values({
          project_id: project.id,
          number,
          title: doc.title,
          status: doc.status,
          scope: doc.scope,
          context: doc.context,
          options: JSON.stringify(doc.options),
          decision: doc.decision,
          consequences: doc.consequences,
          specs: doc.specs,
          requirements: doc.requirements,
          decider_label: doc.decider,
          decided_at: doc.status === 'proposed' ? null : new Date(`${doc.date}T00:00:00Z`),
          decision_date: doc.date,
          origin_kind: doc.origin.kind,
          origin_actor: doc.origin.actor,
          origin_task: doc.origin.task,
          supersedes,
          superseded_by: supersededBy,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const view = toDecisionView(row);
      await audit(ctx, trx, project, 'decision.imported', row.number, undefined, view);
      return view;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflictTaken(doc.id, projectKey);
    throw e;
  }
}

function conflictTaken(id: string, projectKey: string): DomainError {
  return new DomainError('CONFLICT', `${id} already exists in project ${projectKey}.`, {
    hint: 'Import into a project without this decision number; numbers are kept on import.',
  });
}
