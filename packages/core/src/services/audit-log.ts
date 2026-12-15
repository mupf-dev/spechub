import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely';
import type { z } from 'zod';
import { auditHash } from '../audit.ts';
import { CHAIN_MIGRATED_ACTION, legacyHash } from '../audit-legacy.ts';
import { personsOf, revealAuditRows, revealWith } from '../audit-pii.ts';
import { decryptToken, isPiiToken, loadPersonKeys } from '../personal-data.ts';
import { projectFor, type ServiceContext } from '../context.ts';
import type { ActorKind, AuditLogRow, Database, ProjectRow } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { auditFilterSchema } from '../schemas.ts';
import { parseInput } from './input.ts';

/**
 * Reading the audit log (REQ-1.18, ADR-9): per-object history, filtered project listing with
 * id cursors, streamed CSV/JSON export and verification of the hash chain.
 */
export type AuditFilter = z.input<typeof auditFilterSchema>;

export type AuditEntryView = {
  id: string;
  at: string;
  projectKey: string | null;
  actor: {
    kind: ActorKind;
    id: string | null;
    label: string;
    tokenId: string | null;
    /** REQ-1.38: the label is a placeholder (person erased, or key unreadable). */
    erased?: 'erased' | 'unreadable';
  };
  action: string;
  objectType: string;
  objectId: string;
  before: unknown;
  after: unknown;
  requestId: string | null;
};

export type AuditPage = { items: AuditEntryView[]; nextCursor: string | null };

type Row = AuditLogRow & {
  project_key: string | null;
  actor_erased?: 'erased' | 'unreadable' | undefined;
};
type Eb = ExpressionBuilder<Database & { l: Database['audit_log'] }, 'l'>;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const BATCH = 500;
/** Objects that are addressed by uuid; their audit ids are paths ending in `/<uuid>`. */
const UUID_OBJECTS = new Set(['comment', 'comment_thread', 'question', 'external_ref']);
/**
 * Objects whose history includes everything below them (revisions, comments, questions,
 * references; for tasks their questions and references).
 */
const TREE_OBJECTS = new Set(['spec', 'spec_revision', 'plan', 'task']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function toAuditEntryView(r: Row): AuditEntryView {
  return {
    id: r.id,
    at: r.at.toISOString(),
    projectKey: r.project_key,
    actor: {
      kind: r.actor_kind,
      id: r.actor_user_id ?? r.actor_agent_id,
      label: r.actor_label,
      tokenId: r.actor_token_id,
      ...(r.actor_erased && { erased: r.actor_erased }),
    },
    action: r.action,
    objectType: r.object_type,
    objectId: r.object_id,
    before: r.before,
    after: r.after,
    requestId: r.request_id,
  };
}

/** Audit object ids are prefixed with the project key (`KEY/SPEC-1/2`); projects are `KEY`. */
function fullObjectId(projectKey: string, objectType: string | undefined, id: string): string {
  if (objectType === 'project' || id === projectKey || id.startsWith(`${projectKey}/`)) return id;
  return `${projectKey}/${id}`;
}

async function scope(ctx: ServiceContext, projectKey: string | null): Promise<ProjectRow | null> {
  if (projectKey !== null) return projectFor(ctx, projectKey, 'audit.read');
  if (ctx.actor.kind !== 'human' || !ctx.actor.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins can read the whole audit log.', {
      hint: 'Read the audit log of a project you maintain instead.',
    });
  }
  return null;
}

function filterExpr(
  eb: Eb,
  project: ProjectRow | null,
  f: z.output<typeof auditFilterSchema>,
): Expression<SqlBool> {
  const and: Expression<SqlBool>[] = [];
  if (project) and.push(eb('l.project_id', '=', project.id));
  if (f.actorKind) and.push(eb('l.actor_kind', '=', f.actorKind));
  if (f.actorId) {
    and.push(
      eb.or([eb('l.actor_user_id', '=', f.actorId), eb('l.actor_agent_id', '=', f.actorId)]),
    );
  }
  if (f.action) and.push(eb('l.action', 'like', `${likeEscape(f.action)}%`));
  if (f.objectType) and.push(eb('l.object_type', '=', f.objectType));
  if (f.objectId) {
    const id = project ? fullObjectId(project.key, f.objectType, f.objectId) : f.objectId;
    and.push(eb('l.object_id', '=', id));
  }
  if (f.from) and.push(eb('l.at', '>=', new Date(f.from)));
  if (f.to) and.push(eb('l.at', '<=', new Date(f.to)));
  return eb.and(and);
}

function parseFilter(filter: AuditFilter) {
  const f = parseInput(auditFilterSchema, filter);
  if (f.from && f.to && new Date(f.from) > new Date(f.to)) {
    throw validation('from must not be after to.');
  }
  return f;
}

function selectRows(ctx: ServiceContext) {
  return ctx.db
    .selectFrom('audit_log as l')
    .leftJoin('projects as p', 'p.id', 'l.project_id')
    .selectAll('l')
    .select('p.key as project_key');
}

/**
 * Project audit log (maintainer+, workspace admins) or, with `projectKey = null`, the whole
 * log (workspace admins). Newest first; `nextCursor` is the id to continue below.
 */
export async function listAudit(
  ctx: ServiceContext,
  projectKey: string | null,
  filter: AuditFilter,
  page: { limit?: number | undefined; cursor?: string | null | undefined } = {},
): Promise<AuditPage> {
  const f = parseFilter(filter);
  const limit = page.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw validation(`limit must be between 1 and ${MAX_LIMIT}.`);
  }
  const cursor = page.cursor ?? null;
  if (cursor !== null && !/^[1-9]\d{0,18}$/.test(cursor)) {
    throw validation('cursor is invalid.', {
      issues: [{ path: 'cursor', message: 'Use nextCursor of the previous page' }],
    });
  }
  const project = await scope(ctx, projectKey);
  const rows = await selectRows(ctx)
    .where((eb) => filterExpr(eb as unknown as Eb, project, f))
    .$if(cursor !== null, (q) => q.where('l.id', '<', cursor!))
    .orderBy('l.id', 'desc')
    .limit(limit + 1)
    .execute();
  const more = rows.length > limit;
  const items = (await revealAuditRows(ctx.db, more ? rows.slice(0, limit) : rows)).map(
    toAuditEntryView,
  );
  return { items, nextCursor: more ? items[items.length - 1]!.id : null };
}

/**
 * History of one object, oldest first: entries of the object itself, for specs and revisions
 * also of everything below them (revisions, reviews, comments, questions, references), and
 * follow-up entries that created the object (`question.followup_created`).
 * `objectId` may be given with or without the project prefix (`SPEC-1/2` or `KEY/SPEC-1/2`);
 * comments, threads and questions also by their bare id.
 */
export async function getObjectHistory(
  ctx: ServiceContext,
  projectKey: string,
  objectType: string,
  objectId: string,
): Promise<AuditEntryView[]> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const full = fullObjectId(project.key, objectType, objectId);
  const rows = await selectRows(ctx)
    .where('l.project_id', '=', project.id)
    .where((eb) => {
      const self =
        UUID_OBJECTS.has(objectType) && UUID.test(objectId)
          ? eb.and([
              eb('l.object_type', '=', objectType),
              eb('l.object_id', 'like', `%/${objectId}`),
            ])
          : TREE_OBJECTS.has(objectType)
            ? eb.or([
                eb('l.object_id', '=', full),
                eb('l.object_id', 'like', `${likeEscape(full)}/%`),
              ])
            : eb.and([eb('l.object_type', '=', objectType), eb('l.object_id', '=', full)]);
      return eb.or([self, eb(sql<string>`l.after -> 'followUp' ->> 'objectId'`, '=', full)]);
    })
    .orderBy('l.id')
    .execute();
  return (await revealAuditRows(ctx.db, rows)).map(toAuditEntryView);
}

const CSV_COLUMNS = [
  'id',
  'at',
  'project',
  'actor_kind',
  'actor_id',
  'actor_label',
  'token_id',
  'action',
  'object_type',
  'object_id',
  'request_id',
  'before',
  'after',
] as const;

/**
 * RFC 4180 field: quoted if it contains a quote, comma or line break (quotes doubled).
 * Text starting with = + - @ or a tab/CR is prefixed with ' so spreadsheets do not run it as
 * a formula (CSV injection).
 */
export function csvField(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function csvLine(e: AuditEntryView): string {
  const values = [
    e.id,
    e.at,
    e.projectKey,
    e.actor.kind,
    e.actor.id,
    e.actor.label,
    e.actor.tokenId,
    e.action,
    e.objectType,
    e.objectId,
    e.requestId,
    e.before,
    e.after,
  ];
  return `${values.map(csvField).join(',')}\r\n`;
}

/**
 * Streams the filtered audit log (oldest first) as CSV (header + one line per entry, before
 * and after as JSON) or as a JSON array. Permissions are checked before the first chunk.
 */
export function exportAudit(
  ctx: ServiceContext,
  projectKey: string | null,
  filter: AuditFilter,
  format: 'csv' | 'json',
): AsyncIterable<string> {
  return (async function* () {
    if (format !== 'csv' && format !== 'json') throw validation('format must be csv or json.');
    const f = parseFilter(filter);
    const project = await scope(ctx, projectKey);
    yield format === 'csv' ? `${CSV_COLUMNS.join(',')}\r\n` : '[';
    let after: string | null = null;
    let first = true;
    for (;;) {
      const rows: Row[] = await selectRows(ctx)
        .where((eb) => filterExpr(eb as unknown as Eb, project, f))
        .$if(after !== null, (q) => q.where('l.id', '>', after!))
        .orderBy('l.id')
        .limit(BATCH)
        .execute();
      if (!rows.length) break;
      let chunk = '';
      for (const r of await revealAuditRows(ctx.db, rows)) {
        const e = toAuditEntryView(r);
        if (format === 'csv') chunk += csvLine(e);
        else {
          chunk += `${first ? '\n' : ',\n'}${JSON.stringify(e)}`;
          first = false;
        }
      }
      yield chunk;
      after = rows[rows.length - 1]!.id;
      if (rows.length < BATCH) break;
    }
    if (format === 'json') yield first ? ']\n' : '\n]\n';
  })();
}

export type AuditVerification = {
  ok: boolean;
  checked: number;
  firstBrokenId: string | null;
  /**
   * Entries converted from format 1 by migration 0016 (ADR-26): their original hash is
   * recomputed from the decrypted content while every person key of the entry exists
   * (`recomputed`); entries of erased persons cannot be recomputed (`erased`) and are covered
   * by the format-2 chain and the anchor entry only.
   */
  legacy: { entries: number; recomputed: number; erased: number };
};

/**
 * Recomputes every hash of the chain (ADR-9, ADR-26) in id order. Workspace admins only.
 * `checked` counts the entries examined; `firstBrokenId` is the first entry whose hash, link
 * to its predecessor, original (legacy) hash or anchor does not match.
 */
export async function verifyAuditChain(ctx: ServiceContext): Promise<AuditVerification> {
  if (ctx.actor.kind !== 'human' || !ctx.actor.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins can verify the audit chain.');
  }
  return verifyAuditChainUnchecked(ctx.db);
}

/** The verification itself (also used by the admin CLI); no permission check. */
export async function verifyAuditChainUnchecked(
  db: ServiceContext['db'],
): Promise<AuditVerification> {
  let prev: string | null = null;
  let legacyPrev: string | null = null;
  let last: string | null = null;
  let checked = 0;
  const legacy = { entries: 0, recomputed: 0, erased: 0 };
  const broken = (id: string): AuditVerification => ({
    ok: false,
    checked,
    firstBrokenId: id,
    legacy,
  });
  for (;;) {
    const rows: AuditLogRow[] = await db
      .selectFrom('audit_log')
      .selectAll()
      .$if(last !== null, (q) => q.where('id', '>', last!))
      .orderBy('id')
      .limit(1000)
      .execute();
    const legacyRows = rows.filter((r) => r.legacy_hash !== null);
    const keys = legacyRows.length
      ? await loadPersonKeys(db, personsOf(legacyRows))
      : new Map<never, never>();
    for (const r of rows) {
      checked++;
      const hash = auditHash({
        at: r.at,
        project_id: r.project_id,
        actor_kind: r.actor_kind,
        actor_user_id: r.actor_user_id,
        actor_agent_id: r.actor_agent_id,
        actor_token_id: r.actor_token_id,
        actor_label: r.actor_label,
        action: r.action,
        object_type: r.object_type,
        object_id: r.object_id,
        before: r.before,
        after: r.after,
        request_id: r.request_id,
        prev_hash: r.prev_hash,
        format: r.format,
        legacy_hash: r.legacy_hash,
      });
      if (r.prev_hash !== prev || hash !== r.hash) return broken(r.id);
      prev = r.hash;
      if (r.legacy_hash !== null) {
        legacy.entries++;
        const persons = personsOf([r]);
        const readable = [...persons].every((p) => {
          const k = keys.get(p);
          return k !== undefined && 'key' in k;
        });
        if (readable) {
          const clear = {
            ...r,
            actor_label: isPiiToken(r.actor_label)
              ? decryptToken(r.actor_label, keys)
              : r.actor_label,
            before: revealWith(r.before, keys),
            after: revealWith(r.after, keys),
          };
          if (legacyHash(clear, legacyPrev) !== r.legacy_hash) return broken(r.id);
          legacy.recomputed++;
        } else legacy.erased++;
        legacyPrev = r.legacy_hash;
      } else if (r.action === CHAIN_MIGRATED_ACTION && r.actor_kind === 'system') {
        const a = r.after as { legacyHeadHash?: unknown } | null;
        if (a?.legacyHeadHash !== legacyPrev) return broken(r.id);
      }
    }
    if (rows.length < 1000) break;
    last = rows[rows.length - 1]!.id;
  }
  return { ok: true, checked, firstBrokenId: null, legacy };
}
