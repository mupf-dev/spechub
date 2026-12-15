import { randomBytes, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterAll, expect, inject } from 'vitest';
import type { AgentActor, AgentScope, HumanActor, ProjectRole } from '../src/actor.ts';
import { revealAuditRows } from '../src/audit-pii.ts';
import type { ServiceContext } from '../src/context.ts';
import { createDb } from '../src/db/index.ts';
import type { ErrorCode } from '../src/errors.ts';
import { createProject, setMember } from '../src/services/projects.ts';
import { upsertOidcUser } from '../src/services/users.ts';

export const db = createDb(inject('databaseUrl'), 4);
afterAll(async () => {
  await db.destroy();
});

export const uid = () => randomBytes(4).toString('hex');

export async function makeUser(
  name: string,
  opts: { workspaceAdmin?: boolean } = {},
): Promise<HumanActor> {
  const email = `${name.toLowerCase()}-${uid()}@example.test`;
  const row = await upsertOidcUser(db, {
    issuer: 'https://issuer.test',
    subject: `${name}-${uid()}`,
    email,
    displayName: name,
    ...(opts.workspaceAdmin && { bootstrapAdminEmail: email }),
  });
  return {
    kind: 'human',
    userId: row.id,
    displayName: row.display_name,
    isWorkspaceAdmin: row.is_workspace_admin,
  };
}

export function makeAgent(name = 'agent'): AgentActor {
  return { kind: 'agent', agentId: randomUUID(), tokenId: randomUUID(), displayName: name };
}

/**
 * A real agent (row in `agents`) with the given scope in the project, created by the project's
 * admin. The token id is synthetic: services only record it in the audit log.
 */
export async function makeScopedAgent(
  key: string,
  scope: AgentScope,
  name = 'agent',
): Promise<AgentActor> {
  const p = await db
    .selectFrom('projects as p')
    .innerJoin('project_members as m', 'm.project_id', 'p.id')
    .select(['p.id', 'p.workspace_id', 'm.user_id'])
    .where('p.key', '=', key)
    .where('m.role', '=', 'admin')
    .executeTakeFirstOrThrow();
  const a = await db
    .insertInto('agents')
    .values({ workspace_id: p.workspace_id, name, created_by: p.user_id })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('agent_project_scopes')
    .values({ agent_id: a.id, project_id: p.id, scope })
    .execute();
  return { kind: 'agent', agentId: a.id, tokenId: randomUUID(), displayName: name };
}

/** Request id of the `auditOf` call the current async call chain runs in. */
const auditScope = new AsyncLocalStorage<string>();

/**
 * A service context. Its request id (stored in every audit entry) is the one of the enclosing
 * `auditOf` call, else an id of its own, so `auditOf` can tell the entries of the code under
 * test from writes of anything else that runs at the same time (see `auditOf`).
 */
export const ctx = (actor: ServiceContext['actor']): ServiceContext => {
  const own = `test-${randomUUID()}`;
  return {
    db,
    actor,
    get requestId() {
      return auditScope.getStore() ?? own;
    },
  };
};

export const projectKey = () => `P${randomBytes(5).toString('hex').toUpperCase()}`;

export type Team = {
  key: string;
  admin: HumanActor;
  maintainer: HumanActor;
  maintainer2: HumanActor;
  contributor: HumanActor;
  reader: HumanActor;
  outsider: HumanActor;
};

/** A fresh project with one member per role (plus a second maintainer and a non-member). */
export async function makeTeam(): Promise<Team> {
  const [admin, maintainer, maintainer2, contributor, reader, outsider] = await Promise.all(
    ['Alice', 'Maria', 'Mona', 'Carl', 'Rita', 'Otto'].map((n) => makeUser(n)),
  );
  const key = projectKey();
  await createProject(ctx(admin!), { key, name: `Project ${key}` });
  const roles: [HumanActor, ProjectRole][] = [
    [maintainer!, 'maintainer'],
    [maintainer2!, 'maintainer'],
    [contributor!, 'contributor'],
    [reader!, 'reader'],
  ];
  for (const [u, r] of roles) await setMember(ctx(admin!), key, u.userId, r);
  return {
    key,
    admin: admin!,
    maintainer: maintainer!,
    maintainer2: maintainer2!,
    contributor: contributor!,
    reader: reader!,
    outsider: outsider!,
  };
}

export async function expectCode(p: Promise<unknown>, code: ErrorCode): Promise<void> {
  await expect(p).rejects.toMatchObject({ name: 'DomainError', code });
}

/**
 * Runs fn and returns the audit entries it wrote. The audit log is shared by every test of the
 * run, so entries after the start are taken only when they carry fn's request id (contexts from
 * `ctx` use it while fn runs) or none (the system actor of jobs, services called without a
 * context). Writes of other work that overlaps fn – a hook or test that overran its timeout
 * keeps running in the background – carry another request id and are left out.
 */
export async function auditOf(fn: () => Promise<unknown>) {
  const last = await db
    .selectFrom('audit_log')
    .select((eb) => eb.fn.max('id').as('id'))
    .executeTakeFirst();
  const lastId = (last?.id as string | null) ?? '0';
  const requestId = `audit-${randomUUID()}`;
  let error: unknown;
  try {
    await auditScope.run(requestId, fn);
  } catch (e) {
    error = e;
  }
  const entries = await db
    .selectFrom('audit_log')
    .selectAll()
    .where('id', '>', lastId)
    .where((eb) => eb.or([eb('request_id', '=', requestId), eb('request_id', 'is', null)]))
    .orderBy('id')
    .execute();
  // Personal fields are stored encrypted (ADR-26); tests read them like the audit log UI.
  return { entries: await revealAuditRows(db, entries), error };
}
