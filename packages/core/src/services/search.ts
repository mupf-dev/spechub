import { sql } from 'kysely';
import { membershipOf, projectFor, type ServiceContext } from '../context.ts';
import { validation } from '../errors.ts';
import { can } from '../permissions.ts';

export type SearchType = 'spec' | 'decision' | 'requirement' | 'task';

/**
 * One search result. `snippet` is HTML: all text escaped, matched terms wrapped in
 * `<mark>…</mark>`. Requirement and task hits name their spec in `spec`; `project` is the
 * project key.
 */
export type SearchHit = {
  type: SearchType;
  key: string;
  title: string;
  snippet: string;
  revision?: number;
  spec?: string;
  project: string;
};

const ALL_TYPES: readonly SearchType[] = ['spec', 'decision', 'requirement', 'task'];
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
  if (!ids.length || query.trim() === '') return [];
  const tsq = await buildQuery(ctx, query);
  if (tsq === null) return [];
  const db = ctx.db;
  const hits: (SearchHit & { rank: number })[] = [];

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
          r.id as rev_id, r.number as revision, ts_rank(ss.tsv, q.q) as rank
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
          ts_rank(qr.search_tsv, q.q) + coalesce((select max(ts_rank(a.search_tsv, q.q))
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
      select p.key as project, d.number, d.title, ts_rank(d.search_tsv, q.q) as rank,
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
        ts_rank(t.search_tsv, q.q) as rank,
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

  return hits
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map(({ rank: _rank, ...hit }) => hit);
}
