import { sql } from 'kysely';
import { membershipOf, projectFor, type ServiceContext } from '../context.ts';
import { validation } from '../errors.ts';
import { can } from '../permissions.ts';
import { agentCatalogScopeOf } from './catalogs.ts';
import { subscribedControlIds } from './compliance.ts';
import { workspaceIdOf } from './workspace.ts';

export type SearchType =
  'spec' | 'decision' | 'requirement' | 'task' | 'criterion' | 'plan' | 'control';

/**
 * One search result. `snippet` is HTML: all text escaped, matched terms wrapped in
 * `<mark>…</mark>`. Requirement, criterion, task and plan hits name their spec in `spec`;
 * `project` is the project key. `criterion` and `plan` hits only come from exact key matches.
 */
export type SearchHit = {
  type: SearchType;
  key: string;
  title: string;
  snippet: string;
  revision?: number;
  spec?: string;
  /** Catalog key of a `control` hit (workspace level, no project). */
  catalog?: string;
  /** Project key; null for catalog controls. */
  project: string | null;
};

const ALL_TYPES: readonly SearchType[] = [
  'spec',
  'decision',
  'requirement',
  'task',
  'criterion',
  'plan',
  'control',
];
/** Types covered by the full-text index. */
const TEXT_TYPES: readonly SearchType[] = ['spec', 'decision', 'requirement', 'task', 'control'];

/** A whole object key (UX B5), e.g. `REQ-1.8`, `ac-1.8.2`, `ADR-15`. */
const KEY_QUERY = /^(SPEC|REQ|AC|ADR|TASK|PLAN)-([1-9]\d*)(?:\.([1-9]\d*))?(?:\.([1-9]\d*))?$/i;
// Private-use sentinels mark the matches; the snippet is HTML-escaped and they become <mark>.
const START = '\uE000';
const STOP = '\uE001';
const HEADLINE = `StartSel=${START}, StopSel=${STOP}, MaxWords=30, MinWords=12, ShortWord=2, MaxFragments=2, FragmentDelimiter=" … "`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** HTML-safe snippet: everything escaped, matches wrapped in <mark>…</mark>. */
function markSnippet(raw: string): string {
  return escapeHtml(raw).replaceAll(START, '<mark>').replaceAll(STOP, '</mark>');
}

async function visibleProjectIds(ctx: ServiceContext, projectKey: string | null) {
  if (projectKey !== null) return [(await projectFor(ctx, projectKey, 'project.read')).id];
  const a = ctx.actor;
  if (a.kind === 'human') {
    const q = ctx.db.selectFrom('projects').select('projects.id').where('archived_at', 'is', null);
    const rows = a.isWorkspaceAdmin
      ? await q.execute()
      : await q
          .innerJoin('project_members as m', 'm.project_id', 'projects.id')
          .where('m.user_id', '=', a.userId)
          .execute();
    return rows.map((r) => r.id);
  }
  const all = await ctx.db
    .selectFrom('projects')
    .select('id')
    .where('archived_at', 'is', null)
    .execute();
  const ids: string[] = [];
  for (const p of all) {
    if (can(a, 'project.read', await membershipOf(ctx.db, a, p.id))) ids.push(p.id);
  }
  return ids;
}

/**
 * websearch_to_tsquery with the `simple` configuration; the last term additionally matches
 * as a prefix when the query ends in a word character (search as you type).
 */
async function buildQuery(ctx: ServiceContext, query: string): Promise<string | null> {
  const row = await sql<{
    q: string;
  }>`select websearch_to_tsquery('simple', ${query})::text as q`.execute(ctx.db);
  let q = row.rows[0]?.q ?? '';
  if (q.trim() === '') return null;
  if (/[\p{L}\p{N}_]$/u.test(query.trim())) {
    q = q.replace(/'(?:[^']|'')*'(?!.*')/s, (m) => `${m}:*`);
  }
  return q;
}

/** Full-text search over specs, requirements, decisions and tasks (REQ-1.23, ADR-4). */
export async function search(
  ctx: ServiceContext,
  projectKey: string | null,
  query: string,
  opts: { types?: SearchType[]; limit?: number } = {},
): Promise<SearchHit[]> {
  const types = opts.types?.length ? opts.types : ALL_TYPES;
  for (const t of types)
    if (!ALL_TYPES.includes(t)) throw validation(`Unknown search type "${t}".`);
  const limit = opts.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw validation('limit must be an integer between 1 and 100.');
  if (query.length > 500) throw validation('The query is too long (at most 500 characters).');
  const ids = await visibleProjectIds(ctx, projectKey);
  // Catalog controls are workspace content; with a project filter the project's subscribed
  // controls are searched (readable with the project scope alone).
  const withControls = types.includes('control');
  if ((!ids.length && !withControls) || query.trim() === '') return [];
  const exact = ids.length ? await exactKeyHits(ctx, ids, query.trim(), types) : [];
  const tsq = types.some((t) => TEXT_TYPES.includes(t)) ? await buildQuery(ctx, query) : null;
  if (tsq === null) return exact.slice(0, limit);
  const db = ctx.db;
  const hits: (SearchHit & { rank: number })[] = [];
  if (withControls) {
    hits.push(
      ...(projectKey === null
        ? await controlHits(ctx, tsq, limit)
        : await projectControlHits(ctx, projectKey, tsq, limit)),
    );
  }

  // Relevant revisions: the latest revision and the latest approved revision of each spec.
  const relevant = sql`(r.status = 'approved' or r.number = (select max(x.number) from spec_revisions x where x.spec_id = r.spec_id))`;

  if (types.includes('spec')) {
    const rows = await sql<{
      project: string;
      number: number;
      title: string;
      revision: number;
      rank: number;
      snippet: string;
    }>`
      with q as (select ${tsq}::tsquery as q),
      best as (
        select distinct on (s.id) s.id as spec_id, s.number, s.title, p.key as project,
          r.id as rev_id, r.number as revision, ts_rank_cd(ss.tsv, q.q) as rank
        from spec_search ss
        join spec_revisions r on r.id = ss.revision_id
        join specs s on s.id = r.spec_id
        join projects p on p.id = s.project_id
        cross join q
        where s.project_id = any(${ids}::uuid[]) and s.archived_at is null
          and ss.tsv @@ q.q and ${relevant}
        order by s.id, rank desc, (r.status = 'approved') desc
      ),
      top as (select * from best order by rank desc, number limit ${limit})
      select top.project, top.number, top.title, top.revision, top.rank,
        ts_headline('simple', concat_ws(' ', r.context, r.goals, r.non_goals, r.constraints,
          r.open_questions,
          (select string_agg(qr.text || ' ' || coalesce((select string_agg(a.text, ' ' order by a.position)
              from acceptance_criteria a where a.requirement_id = qr.id), ''), ' ' order by qr.position)
           from requirements qr where qr.revision_id = r.id)), q.q, ${HEADLINE}) as snippet
      from top join spec_revisions r on r.id = top.rev_id cross join q`.execute(db);
    for (const r of rows.rows) {
      hits.push({
        type: 'spec',
        key: `SPEC-${r.number}`,
        title: r.title,
        snippet: markSnippet(r.snippet),
        revision: r.revision,
        project: r.project,
        rank: Number(r.rank),
      });
    }
  }

  if (types.includes('requirement')) {
    const rows = await sql<{
      project: string;
      spec: number;
      number: number;
      text: string;
      revision: number;
      rank: number;
      snippet: string;
    }>`
      with q as (select ${tsq}::tsquery as q),
      best as (
        select distinct on (s.id, qr.number) p.key as project, s.number as spec, qr.number,
          qr.text, qr.id as req_id, r.number as revision,
          ts_rank_cd(qr.search_tsv, q.q) + coalesce((select max(ts_rank_cd(a.search_tsv, q.q))
            from acceptance_criteria a where a.requirement_id = qr.id), 0) as rank
        from requirements qr
        join spec_revisions r on r.id = qr.revision_id
        join specs s on s.id = r.spec_id
        join projects p on p.id = s.project_id
        cross join q
        where s.project_id = any(${ids}::uuid[]) and s.archived_at is null and ${relevant}
          and (qr.search_tsv @@ q.q or exists (select 1 from acceptance_criteria a
                where a.requirement_id = qr.id and a.search_tsv @@ q.q))
        order by s.id, qr.number, rank desc, (r.status = 'approved') desc
      ),
      top as (select * from best order by rank desc, spec, number limit ${limit})
      select top.project, top.spec, top.number, top.text, top.revision, top.rank,
        ts_headline('simple', top.text || ' ' || coalesce((select string_agg(a.text, ' ' order by a.position)
          from acceptance_criteria a where a.requirement_id = top.req_id), ''), q.q, ${HEADLINE}) as snippet
      from top cross join q`.execute(db);
    for (const r of rows.rows) {
      const first = r.text.split('\n')[0]!;
      hits.push({
        type: 'requirement',
        key: `REQ-${r.spec}.${r.number}`,
        title: first.length > 120 ? `${first.slice(0, 119)}…` : first,
        snippet: markSnippet(r.snippet),
        revision: r.revision,
        spec: `SPEC-${r.spec}`,
        project: r.project,
        rank: Number(r.rank),
      });
    }
  }

  if (types.includes('decision')) {
    const rows = await sql<{
      project: string;
      number: number;
      title: string;
      rank: number;
      snippet: string;
    }>`
      with q as (select ${tsq}::tsquery as q)
      select p.key as project, d.number, d.title, ts_rank_cd(d.search_tsv, q.q) as rank,
        ts_headline('simple', concat_ws(' ', d.context, d.decision, d.consequences), q.q, ${HEADLINE}) as snippet
      from decisions d join projects p on p.id = d.project_id cross join q
      where d.project_id = any(${ids}::uuid[]) and d.search_tsv @@ q.q
      order by rank desc, d.number
      limit ${limit}`.execute(db);
    for (const r of rows.rows) {
      hits.push({
        type: 'decision',
        key: `ADR-${r.number}`,
        title: r.title,
        snippet: markSnippet(r.snippet),
        project: r.project,
        rank: Number(r.rank),
      });
    }
  }

  if (types.includes('task')) {
    const rows = await sql<{
      project: string;
      number: number;
      title: string;
      spec: number;
      rank: number;
      snippet: string;
    }>`
      with q as (select ${tsq}::tsquery as q)
      select p.key as project, t.number, t.title, s.number as spec,
        ts_rank_cd(t.search_tsv, q.q) as rank,
        ts_headline('simple', concat_ws(' ', t.title, t.description, t.notes), q.q, ${HEADLINE}) as snippet
      from tasks t
      join plans pl on pl.id = t.plan_id
      join specs s on s.id = pl.spec_id
      join projects p on p.id = t.project_id
      cross join q
      where t.project_id = any(${ids}::uuid[]) and t.search_tsv @@ q.q
      order by rank desc, t.number
      limit ${limit}`.execute(db);
    for (const r of rows.rows) {
      hits.push({
        type: 'task',
        key: `TASK-${r.number}`,
        title: r.title,
        snippet: markSnippet(r.snippet),
        spec: `SPEC-${r.spec}`,
        project: r.project,
        rank: Number(r.rank),
      });
    }
  }

  const seen = new Set(exact.map((h) => `${h.project}:${h.type}:${h.key}`));
  return [
    ...exact,
    ...hits
      .filter((h) => !seen.has(`${h.project}:${h.type}:${h.key}`))
      .sort((a, b) => b.rank - a.rank)
      .map(({ rank: _rank, ...hit }) => hit),
  ].slice(0, limit);
}

/**
 * Controls of approved catalog revisions (contract phase 7): every human of the workspace,
 * agents only in catalogs of their catalog scope.
 */
async function controlHits(
  ctx: ServiceContext,
  tsq: string,
  limit: number,
): Promise<(SearchHit & { rank: number })[]> {
  const a = ctx.actor;
  const ws = await workspaceIdOf(ctx.db, a);
  let catalogFilter = sql`true`;
  if (a.kind === 'agent') {
    if (!(await agentCatalogScopeOf(ctx.db, a.agentId, null))) {
      catalogFilter = sql`c.id in (select s.catalog_id from agent_catalog_scopes s
        join agents ag on ag.id = s.agent_id
        where s.agent_id = ${a.agentId} and ag.disabled_at is null and s.catalog_id is not null)`;
    }
  }
  const rows = await sql<{
    catalog: string;
    control_id: string;
    label: string | null;
    title: string;
    revision: number;
    rank: number;
    snippet: string;
  }>`
    with q as (select ${tsq}::tsquery as q)
    select c.key as catalog, x.control_id, x.label, x.title, r.number as revision,
      ts_rank_cd(x.search_tsv, q.q) as rank,
      ts_headline('simple', concat_ws(' ', x.title, x.statement), q.q, ${HEADLINE}) as snippet
    from catalog_controls x
    join catalog_revisions r on r.id = x.revision_id
    join catalogs c on c.id = r.catalog_id
    cross join q
    where c.workspace_id = ${ws} and r.status = 'approved' and x.search_tsv @@ q.q
      and ${catalogFilter}
    order by rank desc, c.key, x.position
    limit ${limit}`.execute(ctx.db);
  return rows.rows.map((r) => ({
    type: 'control' as const,
    key: r.control_id,
    title: `${r.label ?? r.control_id} ${r.title}`,
    snippet: markSnippet(r.snippet),
    revision: r.revision,
    catalog: r.catalog,
    project: null,
    rank: Number(r.rank),
  }));
}

/** Subscribed controls of a project (pinned revisions, selection), project key set. */
async function projectControlHits(
  ctx: ServiceContext,
  projectKey: string,
  tsq: string,
  limit: number,
): Promise<(SearchHit & { rank: number })[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const subscribed = await subscribedControlIds(ctx.db, project);
  if (!subscribed.size) return [];
  const rows = await sql<{
    revision_id: string;
    control_id: string;
    label: string | null;
    title: string;
    revision: number;
    rank: number;
    snippet: string;
  }>`
    with q as (select ${tsq}::tsquery as q)
    select x.revision_id, x.control_id, x.label, x.title, r.number as revision,
      ts_rank_cd(x.search_tsv, q.q) as rank,
      ts_headline('simple', concat_ws(' ', x.title, x.statement), q.q, ${HEADLINE}) as snippet
    from catalog_controls x
    join catalog_revisions r on r.id = x.revision_id
    cross join q
    where x.revision_id = any(${[...subscribed.keys()]}::uuid[]) and x.search_tsv @@ q.q
    order by rank desc, x.position
    limit ${limit * 4}`.execute(ctx.db);
  return rows.rows
    .filter((r) => subscribed.get(r.revision_id)!.ids.has(r.control_id))
    .slice(0, limit)
    .map((r) => ({
      type: 'control' as const,
      key: r.control_id,
      title: `${r.label ?? r.control_id} ${r.title}`,
      snippet: markSnippet(r.snippet),
      revision: r.revision,
      catalog: subscribed.get(r.revision_id)!.catalog,
      project: projectKey,
      rank: Number(r.rank),
    }));
}

const firstLine = (s: string, max = 120) => {
  const first = s.trim().split('\n')[0] ?? '';
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
};
const plainSnippet = (raw: string) => {
  const s = raw.replace(/\s+/g, ' ').trim();
  return escapeHtml(s.length > 240 ? `${s.slice(0, 239).trimEnd()}…` : s);
};

/**
 * Exact key match (UX B5): when the whole query is a SPEC/REQ/AC/ADR/TASK/PLAN key, the object
 * with that key in each visible project (requirements and criteria: latest approved revision
 * containing them, else the latest revision). Archived specs and their children are skipped.
 */
async function exactKeyHits(
  ctx: ServiceContext,
  ids: string[],
  query: string,
  types: readonly SearchType[],
): Promise<SearchHit[]> {
  const m = KEY_QUERY.exec(query);
  if (!m) return [];
  const kind = m[1]!.toUpperCase();
  const [a, b, c] = [m[2], m[3], m[4]].map((x) => (x === undefined ? undefined : Number(x)));
  const db = ctx.db;
  const out: SearchHit[] = [];
  const want = (t: SearchType) => types.includes(t);
  const projects = db.selectFrom('projects').select(['id', 'key']).where('id', 'in', ids);
  const projectKeyOf = new Map((await projects.execute()).map((p) => [p.id, p.key] as const));

  if (kind === 'SPEC' && b === undefined && want('spec')) {
    const rows = await db
      .selectFrom('specs as s')
      .select(['s.project_id', 's.number', 's.title'])
      .select(
        sql<number | null>`(select r.number from spec_revisions r where r.spec_id = s.id
          order by (r.status = 'approved') desc, r.number desc limit 1)`.as('revision'),
      )
      .select(
        sql<string | null>`(select r.context from spec_revisions r where r.spec_id = s.id
          order by (r.status = 'approved') desc, r.number desc limit 1)`.as('context'),
      )
      .where('s.project_id', 'in', ids)
      .where('s.number', '=', a!)
      .where('s.archived_at', 'is', null)
      .execute();
    for (const r of rows)
      out.push({
        type: 'spec',
        key: `SPEC-${r.number}`,
        title: r.title,
        snippet: plainSnippet(r.context ?? ''),
        ...(r.revision !== null && { revision: r.revision }),
        project: projectKeyOf.get(r.project_id)!,
      });
  }

  if (
    (kind === 'REQ' && b !== undefined && c === undefined && want('requirement')) ||
    (kind === 'AC' && c !== undefined && want('criterion'))
  ) {
    const rows = await sql<{
      project_id: string;
      spec: number;
      revision: number;
      text: string;
      ac_text: string | null;
    }>`
      select distinct on (s.id) s.project_id, s.number as spec, r.number as revision, q.text,
        ${kind === 'AC' ? sql`a.text` : sql`null`} as ac_text
      from requirements q
      join spec_revisions r on r.id = q.revision_id
      join specs s on s.id = r.spec_id
      ${kind === 'AC' ? sql`join acceptance_criteria a on a.requirement_id = q.id and a.number = ${c!}` : sql``}
      where s.project_id = any(${ids}::uuid[]) and s.archived_at is null
        and s.number = ${a!} and q.number = ${b!}
      order by s.id, (r.status in ('approved', 'superseded')) desc, (r.status = 'approved') desc,
        r.number desc`.execute(db);
    for (const r of rows.rows) {
      const text = r.ac_text ?? r.text;
      out.push({
        type: kind === 'AC' ? 'criterion' : 'requirement',
        key: kind === 'AC' ? `AC-${a}.${b}.${c}` : `REQ-${a}.${b}`,
        title: firstLine(text),
        snippet: plainSnippet(text),
        revision: r.revision,
        spec: `SPEC-${r.spec}`,
        project: projectKeyOf.get(r.project_id)!,
      });
    }
  }

  if (kind === 'ADR' && b === undefined && want('decision')) {
    const rows = await db
      .selectFrom('decisions')
      .select(['project_id', 'number', 'title', 'decision', 'context'])
      .where('project_id', 'in', ids)
      .where('number', '=', a!)
      .execute();
    for (const r of rows)
      out.push({
        type: 'decision',
        key: `ADR-${r.number}`,
        title: r.title,
        snippet: plainSnippet(r.decision || r.context),
        project: projectKeyOf.get(r.project_id)!,
      });
  }

  if ((kind === 'TASK' || kind === 'PLAN') && b === undefined) {
    const isTask = kind === 'TASK';
    if (want(isTask ? 'task' : 'plan')) {
      const rows = isTask
        ? await db
            .selectFrom('tasks as t')
            .innerJoin('plans as p', 'p.id', 't.plan_id')
            .innerJoin('specs as s', 's.id', 'p.spec_id')
            .select([
              't.project_id',
              't.number',
              't.title',
              't.description as text',
              's.number as spec',
            ])
            .where('t.project_id', 'in', ids)
            .where('t.number', '=', a!)
            .execute()
        : await db
            .selectFrom('plans as p')
            .innerJoin('specs as s', 's.id', 'p.spec_id')
            .select([
              'p.project_id',
              'p.number',
              'p.title',
              'p.approach as text',
              's.number as spec',
            ])
            .where('p.project_id', 'in', ids)
            .where('p.number', '=', a!)
            .execute();
      for (const r of rows)
        out.push({
          type: isTask ? 'task' : 'plan',
          key: `${kind}-${r.number}`,
          title: r.title,
          snippet: plainSnippet(r.text),
          spec: `SPEC-${r.spec}`,
          project: projectKeyOf.get(r.project_id)!,
        });
    }
  }
  return out;
}
