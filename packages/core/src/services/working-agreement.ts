import type { Transaction } from 'kysely';
import { z } from 'zod';
import type { SystemActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import {
  checkVersion,
  inTransaction,
  membershipOf,
  projectFor,
  type ServiceContext,
} from '../context.ts';
import type { Db } from '../db/index.ts';
import type { Database, WorkingAgreementVersionRow } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { can, WORKING_AGREEMENT_AGENT_HINT } from '../permissions.ts';
import { parseInput } from './input.ts';
import { loadWorkspace, workspaceIdOf } from './workspace.ts';

/**
 * Working agreement (REQ-1.32): how agents (and humans) work with SpecHub. One Markdown text
 * per project plus a workspace default that applies when the project has none. Every save is
 * a new version with author, time and note; changes are audited. Project maintainers+ edit the
 * project agreement, workspace admins the default; agents read but never edit. Saving an empty
 * text for a project removes its own agreement, so the workspace default applies again.
 */

export type WorkingAgreementSource = 'project' | 'workspace' | 'none';

export type WorkingAgreementView = {
  /** Project key; null for the workspace default. */
  project: string | null;
  /** Where the effective text comes from. */
  source: WorkingAgreementSource;
  /** Effective text (project, else workspace default, else empty). */
  text: string;
  /** Version of the effective text; 0 without any agreement. */
  effectiveVersion: number;
  updatedAt: string | null;
  updatedBy: string | null;
  note: string;
  /** Version of the record this endpoint edits (ETag, If-Match); 0 = never saved. */
  version: number;
  /** The record's own text: empty when a project has no own agreement. */
  ownText: string;
  /** Whether the caller may save a new version of this record. */
  canEdit: boolean;
};

export type WorkingAgreementVersionView = {
  version: number;
  text: string;
  note: string;
  author: string;
  authorKind: 'human' | 'system';
  createdAt: string;
};

export const workingAgreementInputSchema = z.strictObject({
  text: z
    .string()
    .max(50000)
    .describe('Markdown text; empty (project only) = use the workspace default again'),
  note: z.string().trim().max(500).default('').describe('What changed and why (version note)'),
});
export type WorkingAgreementInput = z.input<typeof workingAgreementInputSchema>;

/** German default of the workspace (seeded once when the workspace has no agreement). */
export const DEFAULT_WORKING_AGREEMENT = `# Arbeitsweise mit SpecHub

- **Specs aktuell halten:** Jede Funktionsänderung als Spec-Änderung vorschlagen (\`propose_spec_change\`) und zur Prüfung einreichen (\`request_review\`); nie selbst freigeben.
- **Prüfungen mit Menschen:** Prüfungen immer mit namentlichem Menschen als Prüfer anfordern (bzw. die Standard-Prüfer des Projekts).
- **Entscheidungen aus dem Chat:** mit \`record_human_decision\` und wörtlichem Zitat erfassen; nie Zitate erfinden.
- **Aufgaben:** \`claim_task\`, Fortschritt per \`update_task\`, Nachweise (Commit-URL, Testergebnis) per \`add_task_evidence\`, am Ende \`in_review\` – \`done\` setzt ein Mensch.
- **Kleine Scheiben:** kleine, einzeln lauffähige Scheiben; jede Scheibe gemergt, getestet, deployt; dem Menschen sagen, was testbar ist.
- **Fragen statt raten:** offene Punkte als Frage (\`ask_question\`); mehrere Entscheidungen einzeln vorlegen.
- **Keine Secrets** in Specs, Kommentaren und Nachweisen.
`;

const SYSTEM: SystemActor = { kind: 'system', displayName: 'SpecHub' };
type Exec = Db | Transaction<Database>;

async function latest(
  db: Exec,
  workspaceId: string,
  projectId: string | null,
): Promise<WorkingAgreementVersionRow | undefined> {
  return db
    .selectFrom('working_agreement_versions')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .$if(projectId === null, (q) => q.where('project_id', 'is', null))
    .$if(projectId !== null, (q) => q.where('project_id', '=', projectId!))
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
}

const hasText = (r: WorkingAgreementVersionRow | undefined): r is WorkingAgreementVersionRow =>
  r !== undefined && r.text.trim() !== '';

function view(
  project: string | null,
  own: WorkingAgreementVersionRow | undefined,
  fallback: WorkingAgreementVersionRow | undefined,
  canEdit: boolean,
): WorkingAgreementView {
  const eff = hasText(own) ? own : project !== null && hasText(fallback) ? fallback : undefined;
  return {
    project,
    source: eff === undefined ? 'none' : eff === own && project !== null ? 'project' : 'workspace',
    text: eff?.text ?? '',
    effectiveVersion: eff?.version ?? 0,
    updatedAt: eff ? eff.created_at.toISOString() : null,
    updatedBy: eff?.author_label ?? null,
    note: eff?.note ?? '',
    version: own?.version ?? 0,
    ownText: own?.text ?? '',
    canEdit,
  };
}

function versionView(r: WorkingAgreementVersionRow): WorkingAgreementVersionView {
  return {
    version: r.version,
    text: r.text,
    note: r.note,
    author: r.author_label,
    authorKind: r.author_kind,
    createdAt: r.created_at.toISOString(),
  };
}

const isAdmin = (ctx: ServiceContext) => ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin;

async function canEditProject(ctx: ServiceContext, projectId: string): Promise<boolean> {
  const m = await membershipOf(ctx.db, ctx.actor, projectId);
  return can(ctx.actor, 'working_agreement.edit', m, isAdmin(ctx));
}

/** Working agreement of a project: its own, else the workspace default (REQ-1.32). */
export async function getProjectWorkingAgreement(
  ctx: ServiceContext,
  projectKey: string,
): Promise<WorkingAgreementView> {
  const p = await projectFor(ctx, projectKey, 'project.read');
  const [own, ws] = await Promise.all([
    latest(ctx.db, p.workspace_id, p.id),
    latest(ctx.db, p.workspace_id, null),
  ]);
  return view(p.key, own, ws, await canEditProject(ctx, p.id));
}

/** Workspace default working agreement; readable by every human and agent of the workspace. */
export async function getWorkspaceWorkingAgreement(
  ctx: ServiceContext,
): Promise<WorkingAgreementView> {
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  return view(null, await latest(ctx.db, ws, null), undefined, isAdmin(ctx));
}

/** Project agreement if a key is given, else the workspace default (MCP get_working_agreement). */
export async function getWorkingAgreement(
  ctx: ServiceContext,
  projectKey?: string,
): Promise<WorkingAgreementView> {
  return projectKey === undefined
    ? getWorkspaceWorkingAgreement(ctx)
    : getProjectWorkingAgreement(ctx, projectKey);
}

/** All versions of the project's own agreement (or of the workspace default), newest first. */
export async function listWorkingAgreementVersions(
  ctx: ServiceContext,
  projectKey: string | null,
): Promise<WorkingAgreementVersionView[]> {
  let ws: string;
  let projectId: string | null = null;
  if (projectKey === null) ws = await workspaceIdOf(ctx.db, ctx.actor);
  else {
    const p = await projectFor(ctx, projectKey, 'project.read');
    ws = p.workspace_id;
    projectId = p.id;
  }
  const rows = await ctx.db
    .selectFrom('working_agreement_versions')
    .selectAll()
    .where('workspace_id', '=', ws)
    .$if(projectId === null, (q) => q.where('project_id', 'is', null))
    .$if(projectId !== null, (q) => q.where('project_id', '=', projectId!))
    .orderBy('version', 'desc')
    .execute();
  return rows.map(versionView);
}

function agentRefused(): DomainError {
  return new DomainError('FORBIDDEN', 'Agents cannot change the working agreement.', {
    hint: WORKING_AGREEMENT_AGENT_HINT,
  });
}

/**
 * Saves a new version of the project's agreement (maintainer+) or, with `projectKey` null, of
 * the workspace default (workspace admins). Needs the current version (If-Match; 0 for the
 * first save). Audited as `working_agreement.updated`.
 */
export async function saveWorkingAgreement(
  ctx: ServiceContext,
  projectKey: string | null,
  input: WorkingAgreementInput,
  expectedVersion: number | undefined,
): Promise<WorkingAgreementView> {
  const actor = ctx.actor;
  if (actor.kind !== 'human') throw agentRefused();
  const data = parseInput(workingAgreementInputSchema, input);
  const text = data.text.replace(/\r\n?/g, '\n');
  if (projectKey === null) {
    if (!actor.isWorkspaceAdmin) {
      throw new DomainError(
        'FORBIDDEN',
        'Only workspace admins can change the default working agreement.',
        { hint: 'Ask a workspace admin, or set a project working agreement as maintainer.' },
      );
    }
    if (text.trim() === '') {
      throw new DomainError('VALIDATION_FAILED', 'text: the workspace default cannot be empty.', {
        details: { issues: [{ path: 'text', message: 'required' }] },
      });
    }
  }
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    let ws: string;
    let project: { id: string; key: string } | null = null;
    if (projectKey === null) {
      ws = (await loadWorkspace(trx, await workspaceIdOf(trx, actor), true)).id;
    } else {
      const p = await projectFor(tctx, projectKey, 'working_agreement.edit');
      await trx.selectFrom('projects').select('id').where('id', '=', p.id).forUpdate().execute();
      ws = p.workspace_id;
      project = { id: p.id, key: p.key };
    }
    const before = await latest(trx, ws, project?.id ?? null);
    const what =
      project === null ? 'Default working agreement' : `Working agreement of ${project.key}`;
    checkVersion(before?.version ?? 0, expectedVersion, what);
    const row = await trx
      .insertInto('working_agreement_versions')
      .values({
        workspace_id: ws,
        project_id: project?.id ?? null,
        version: (before?.version ?? 0) + 1,
        text,
        note: data.note,
        author_kind: 'human',
        author_user_id: actor.userId,
        author_label: actor.displayName,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const snap = (r: WorkingAgreementVersionRow) => ({
      version: r.version,
      text: r.text,
      note: r.note,
    });
    await appendAudit(trx, actor, {
      projectId: project?.id ?? null,
      action: 'working_agreement.updated',
      objectType: 'working_agreement',
      objectId:
        project === null ? 'workspace/working-agreement' : `${project.key}/working-agreement`,
      before: before ? snap(before) : null,
      after: snap(row),
      requestId: ctx.requestId,
    });
    const fallback = project === null ? undefined : await latest(trx, ws, null);
    return view(project?.key ?? null, row, fallback, true);
  });
}

/**
 * Seeds the German default agreement for every workspace that has none yet (never overwrites;
 * a saved version, even an older one, counts as existing). Returns the number of seeded
 * workspaces. Audited as `working_agreement.seeded` by the system.
 */
export async function seedDefaultWorkingAgreement(db: Db): Promise<number> {
  return inTransaction(db, async (trx) => {
    const missing = await trx
      .selectFrom('workspaces as w')
      .select('w.id')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('working_agreement_versions as v')
              .select('v.id')
              .whereRef('v.workspace_id', '=', 'w.id')
              .where('v.project_id', 'is', null),
          ),
        ),
      )
      .forUpdate()
      .execute();
    for (const w of missing) {
      const row = await trx
        .insertInto('working_agreement_versions')
        .values({
          workspace_id: w.id,
          project_id: null,
          version: 1,
          text: DEFAULT_WORKING_AGREEMENT,
          note: 'Standard von SpecHub',
          author_kind: 'system',
          author_user_id: null,
          author_label: SYSTEM.displayName,
        })
        .onConflict((oc) => oc.doNothing())
        .returning('version')
        .executeTakeFirst();
      if (!row) continue;
      await appendAudit(trx, SYSTEM, {
        projectId: null,
        action: 'working_agreement.seeded',
        objectType: 'working_agreement',
        objectId: 'workspace/working-agreement',
        after: { version: 1, text: DEFAULT_WORKING_AGREEMENT, note: 'Standard von SpecHub' },
      });
    }
    return missing.length;
  });
}

// ---------------------------------------------------------------------------------------------
// Context bundle section (short form)

const MAX_ITEMS = 15;
const MAX_ITEM_CHARS = 300;
const MAX_PARAGRAPH_CHARS = 800;
const LIST_ITEM = /^ ?(?:[-*+]|\d+[.)])\s+(.*)$/;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * Short form of an agreement for the context bundle: its top-level list items (continuation
 * lines joined), or without a list its first paragraph; long texts are clipped.
 */
export function workingAgreementShortForm(text: string): string[] {
  const items: string[] = [];
  let current: string | null = null;
  let nested = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const m = LIST_ITEM.exec(line);
    if (m) {
      if (current !== null) items.push(current);
      current = m[1]!.trim();
      nested = false;
    } else if (current === null) {
      continue;
    } else if (/^\s+(?:[-*+]|\d+[.)])\s/.test(line)) {
      nested = true; // nested lists are left out of the short form
    } else if (/^\s+\S/.test(line)) {
      if (!nested) current = `${current} ${line.trim()}`;
    } else {
      items.push(current);
      current = null;
    }
  }
  if (current !== null) items.push(current);
  if (items.length > 0) {
    const out = items.slice(0, MAX_ITEMS).map((i) => `- ${clip(i, MAX_ITEM_CHARS)}`);
    if (items.length > MAX_ITEMS) {
      out.push(`- … ${items.length - MAX_ITEMS} more in the full text`);
    }
    return out;
  }
  const paragraph = text
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split('\n')
        .filter((l) => !/^\s{0,3}#/.test(l))
        .join(' ')
        .trim(),
    )
    .find((p) => p !== '');
  return paragraph ? [clip(paragraph, MAX_PARAGRAPH_CHARS)] : [];
}

/** `## Working agreement` section of the context bundle (REQ-1.32). */
export function workingAgreementSection(a: WorkingAgreementView, projectKey: string): string[] {
  const out = ['## Working agreement', ''];
  const body = a.source === 'none' ? [] : workingAgreementShortForm(a.text);
  if (body.length === 0) {
    out.push('_None._', '');
    return out;
  }
  const source =
    a.source === 'project'
      ? `project ${projectKey}`
      : 'workspace default (the project has no own agreement)';
  out.push(
    `> How to work in this project: ${source}, version ${a.effectiveVersion}${a.updatedAt ? ` of ${a.updatedAt.slice(0, 10)}` : ''}. Short form; full text: get_working_agreement (REST: GET /api/v1/projects/${projectKey}/working-agreement). Agents cannot change it; suggest changes with ask_question.`,
    '',
    ...body,
    '',
  );
  return out;
}
