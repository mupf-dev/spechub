import type { z } from 'zod';
import { appendAudit } from '../audit.ts';
import { membershipOf, projectFor, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { ExternalRefRow, ProjectRow } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { parseSpecKey, specKey } from '../model.ts';
import { assertCan, can } from '../permissions.ts';
import { externalRefInputSchema } from '../schemas.ts';
import { parseInput } from './input.ts';
import { taskIdOf } from './plans.ts';

/** External reference (ADR-12) attached to a spec or (phase 4) a task. */
export type ExternalRefView = {
  id: string;
  system: string;
  type: string;
  url: string;
  externalId: string | null;
  createdAt: string;
};
export type ExternalRefTarget = { spec: string } | { task: string };
export type ExternalRefInput = z.input<typeof externalRefInputSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toView(r: ExternalRefRow): ExternalRefView {
  return {
    id: r.id,
    system: r.system,
    type: r.type,
    url: r.url,
    externalId: r.external_id,
    createdAt: r.created_at.toISOString(),
  };
}

type ResolvedTarget = { column: 'spec_id' | 'task_id'; id: string; path: string };

/** Resolves the target; `path` is the audit path segment (`SPEC-n` or `TASK-n`). */
async function targetOf(
  db: Db,
  project: ProjectRow,
  target: ExternalRefTarget,
): Promise<ResolvedTarget> {
  if ('task' in target) {
    return { column: 'task_id', id: await taskIdOf(db, project, target.task), path: target.task };
  }
  const n = parseSpecKey(target.spec);
  const spec =
    n === null
      ? undefined
      : await db
          .selectFrom('specs')
          .select(['id', 'number'])
          .where('project_id', '=', project.id)
          .where('number', '=', n)
          .executeTakeFirst();
  if (!spec) throw new DomainError('NOT_FOUND', `Spec ${target.spec} not found`);
  return { column: 'spec_id', id: spec.id, path: specKey(spec.number) };
}

/** Audit path segment of an existing reference. */
async function pathOf(db: Db, row: ExternalRefRow): Promise<string> {
  if (row.task_id) {
    const t = await db
      .selectFrom('tasks')
      .select('number')
      .where('id', '=', row.task_id)
      .executeTakeFirst();
    return t ? `TASK-${t.number}` : '-';
  }
  const spec = row.spec_id
    ? await db.selectFrom('specs').select('number').where('id', '=', row.spec_id).executeTakeFirst()
    : undefined;
  return spec ? specKey(spec.number) : '-';
}

export async function listExternalRefs(
  ctx: ServiceContext,
  projectKey: string,
  target: ExternalRefTarget,
): Promise<ExternalRefView[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const t = await targetOf(ctx.db, project, target);
  const rows = await ctx.db
    .selectFrom('external_refs')
    .selectAll()
    .where(t.column, '=', t.id)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return rows.map(toView);
}

/** Contributors and `propose` agents may add references; the URL must be http(s). */
export async function addExternalRef(
  ctx: ServiceContext,
  projectKey: string,
  target: ExternalRefTarget,
  input: ExternalRefInput,
): Promise<ExternalRefView> {
  const data = parseInput(externalRefInputSchema, input);
  const a = ctx.actor;
  return ctx.db.transaction().execute(async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'external_ref.add');
    const t = await targetOf(trx, project, target);
    const row = await trx
      .insertInto('external_refs')
      .values({
        project_id: project.id,
        spec_id: t.column === 'spec_id' ? t.id : null,
        task_id: t.column === 'task_id' ? t.id : null,
        system: data.system,
        type: data.type,
        url: data.url,
        external_id: data.externalId ?? null,
        created_by_kind: a.kind,
        created_by_user_id: a.kind === 'human' ? a.userId : null,
        created_by_agent_id: a.kind === 'agent' ? a.agentId : null,
        created_by_label: a.displayName,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const view = toView(row);
    await appendAudit(trx, a, {
      projectId: project.id,
      action: 'external_ref.added',
      objectType: 'external_ref',
      objectId: `${project.key}/${t.path}/${row.id}`,
      after: { ...view, ...('task' in target ? { task: t.path } : { spec: t.path }) },
      requestId: ctx.requestId,
    });
    return view;
  });
}

/** Maintainers and admins may remove any reference, others only the ones they created. */
export async function removeExternalRef(
  ctx: ServiceContext,
  projectKey: string,
  refId: string,
): Promise<void> {
  const a = ctx.actor;
  await ctx.db.transaction().execute(async (trx) => {
    const tctx = { ...ctx, db: trx };
    const project = await projectFor(tctx, projectKey, 'project.read');
    const row = UUID.test(refId)
      ? await trx
          .selectFrom('external_refs')
          .selectAll()
          .where('id', '=', refId)
          .where('project_id', '=', project.id)
          .forUpdate()
          .executeTakeFirst()
      : undefined;
    if (!row) throw new DomainError('NOT_FOUND', `External reference ${refId} not found`);
    const m = await membershipOf(trx, a, project.id);
    const own =
      a.kind === 'agent'
        ? row.created_by_agent_id === a.agentId
        : row.created_by_user_id === a.userId;
    if (!(own && can(a, 'external_ref.add', m))) {
      if (!can(a, 'external_ref.remove', m) && own) assertCan(a, 'external_ref.add', m);
      if (!can(a, 'external_ref.remove', m)) {
        throw new DomainError(
          'FORBIDDEN',
          'Only maintainers or its creator may remove this reference.',
          {
            hint: 'Ask a maintainer to remove it.',
          },
        );
      }
    }
    const path = await pathOf(trx, row);
    await trx.deleteFrom('external_refs').where('id', '=', row.id).execute();
    await appendAudit(trx, a, {
      projectId: project.id,
      action: 'external_ref.removed',
      objectType: 'external_ref',
      objectId: `${project.key}/${path}/${row.id}`,
      before: row.task_id
        ? { ...toView(row), task: path }
        : { ...toView(row), spec: path === '-' ? null : path },
      requestId: ctx.requestId,
    });
  });
}
