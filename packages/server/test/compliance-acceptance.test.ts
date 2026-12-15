import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { addDays, runDeviationCheck, utcDay } from '@spechub/core';
import { createMcpHttpServer } from '@spechub/mcp';
import type { Ajv as AjvInstance } from 'ajv';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  db,
  devLogin,
  makeApp,
  projectKey,
  uid,
  type Session,
  type TestAgent,
} from './helpers.ts';

/**
 * Compliance acceptance flow (T-7.16, SPEC-2, docs/contracts/phase7.md "Acceptance flow")
 * against the real app and the real MCP server (in-process HTTP listeners) with real Postgres:
 * import BSI Grundschutz++ → approve in catalog solo mode with an override → a project
 * subscribes → an agent proposes a mapping via MCP → a maintainer accepts → the task's context
 * bundle contains the control → a deviation passes its deadline (deviation job with injected
 * `now`) → coverage shows the gap → the SoA OSCAL export validates against the OSCAL 1.2.3
 * component definition schema. The steps build on each other and run in order.
 */

// ajv is a dev dependency of core (OSCAL schema tests); resolve it from there.
const requireFromCore = createRequire(new URL('../../core/package.json', import.meta.url));
const { Ajv } = requireFromCore('ajv') as {
  Ajv: new (options?: { strict?: boolean; allErrors?: boolean }) => AjvInstance;
};

const addFormats = requireFromCore('ajv-formats') as (ajv: AjvInstance) => AjvInstance;
const fixture = (name: string) =>
  new URL(`../../core/test/fixtures/oscal/${name}`, import.meta.url);

let app: FastifyInstance;
const mcpServer = createMcpHttpServer({ db, log: () => {} });
let mcpBase: string;
let wsAdmin: Session; // workspace admin
let clara: Session; // compliance manager (catalog author and, in solo mode, approver)
let olga: Session; // project admin
let maria: Session; // maintainer, deviation owner
let bot: TestAgent; // agent with project scope `propose`
let mcp: Client;
let settingsBefore: { catalogApprovalMode: string; catalogRequiredApprovals: number };
const adminEmail = `accadmin-${uid()}@example.test`;
const K = `G${randomBytes(4).toString('hex').toUpperCase()}`;
const key = projectKey();
const P = `/api/v1/projects/${key}`;
const C = `/api/v1/catalogs/${K}`;
const deadline = addDays(utcDay(new Date()), 7);
let proposalId: string;

async function ok(res: Awaited<ReturnType<typeof call>>, status = 200) {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode} ${res.body}`);
  }
  return res.body ? res.json() : undefined;
}

async function setCatalogSettings(body: Record<string, unknown>) {
  const s = await call(app, wsAdmin, 'GET', '/api/v1/workspace/settings');
  return ok(
    await call(app, wsAdmin, 'PATCH', '/api/v1/workspace/settings', {
      body,
      ifMatch: s.headers.etag as string,
    }),
  );
}

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

async function tool(name: string, args: Record<string, unknown>) {
  const r = (await mcp.callTool({ name, arguments: args })) as ToolResult;
  const last = r.content.at(-1)!.text;
  let data: unknown = last;
  try {
    data = JSON.parse(last);
  } catch {
    // Markdown
  }
  if (r.isError) throw new Error(`${name} failed: ${last}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { data: data as any, texts: r.content.map((c) => c.text) };
}

const control = async (id: string) => {
  const cov = await ok(await call(app, olga, 'GET', `${P}/compliance/coverage`));
  return (cov.catalogs[0].controls as { id: string; status: string }[]).find((c) => c.id === id);
};

beforeAll(async () => {
  ({ app } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail }));
  await new Promise<void>((r) => mcpServer.listen(0, '127.0.0.1', r));
  mcpBase = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}`;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
    payload: JSON.stringify({ email: adminEmail, displayName: 'Acceptance Admin' }),
  });
  const cookie = res.cookies.find((x) => x.name === 'spechub_session')!;
  wsAdmin = {
    cookie: `spechub_session=${cookie.value}`,
    token: cookie.value,
    id: res.json().id,
    email: adminEmail,
    displayName: 'Acceptance Admin',
  };
  clara = await devLogin(app, 'Clara');
  olga = await devLogin(app, 'Olga');
  maria = await devLogin(app, 'Maria');
  await ok(
    await call(app, wsAdmin, 'PUT', `/api/v1/workspace/roles/${clara.id}/compliance_manager`),
  );
  settingsBefore = await ok(await call(app, wsAdmin, 'GET', '/api/v1/workspace/settings'));
});

afterAll(async () => {
  // The workspace is shared by all test files: restore the catalog approval settings.
  if (settingsBefore) {
    await setCatalogSettings({
      catalogApprovalMode: settingsBefore.catalogApprovalMode,
      catalogRequiredApprovals: settingsBefore.catalogRequiredApprovals,
    }).catch(() => undefined);
  }
  await mcp?.close();
  await mcpServer.closeMcp();
  await new Promise((r) => mcpServer.close(r));
  await app.close();
});

describe('compliance acceptance flow (T-7.16)', () => {
  it('1. a compliance manager previews and imports BSI Grundschutz++ (OSCAL) as a draft', async () => {
    const oscal = gunzipSync(
      readFileSync(fixture('bsi-grundschutzpp-resolved-catalog.json.gz')),
    ).toString('utf8');
    const body = JSON.parse(oscal) as unknown;
    const preview = await ok(
      await call(app, clara, 'POST', '/api/v1/catalogs/import/preview', { body: { oscal: body } }),
    );
    expect(preview).toMatchObject({
      title: 'Anwenderkatalog Grundschutz++',
      counts: { groups: 160, controls: 1001 },
      exists: false,
    });
    // The document is the shipped BSIGSPP template's source: the template key is suggested.
    expect(preview.suggestedKey).toMatch(/^BSIGSPP\d*$/);
    const rev = await ok(
      await call(app, clara, 'POST', '/api/v1/catalogs/import', {
        body: {
          catalog: K,
          oscal: body,
          source: {
            publisher: 'Bundesamt für Sicherheit in der Informationstechnik (BSI)',
            licence: 'CC BY-SA 4.0',
            attribution: '„Anwenderkatalog Grundschutz++“ by the BSI, CC BY-SA 4.0.',
          },
        },
      }),
      201,
    );
    expect(rev).toMatchObject({ catalog: K, number: 1, status: 'draft' });
    const gc = await ok(await call(app, clara, 'GET', `${C}/controls/GC.1.1?revision=1`));
    expect(gc.control).toMatchObject({
      id: 'GC.1.1',
      title: 'Errichtung und Aufrechterhaltung eines ISMS',
    });
  });

  it('2. in catalog solo mode the author approves despite an open comment, with an override reason', async () => {
    await setCatalogSettings({ catalogApprovalMode: 'solo', catalogRequiredApprovals: 1 });
    const r1 = await ok(await call(app, clara, 'GET', `${C}/revisions/1?content=false`));
    const submitted = await ok(
      await call(app, clara, 'POST', `${C}/revisions/1/submit`, { ifMatch: r1.version }),
    );
    expect(submitted.status).toBe('in_review');
    await ok(
      await call(app, clara, 'POST', `${C}/revisions/1/comments`, {
        body: { anchor: { kind: 'control', key: 'GC.1.2' }, body: 'Check the wording later.' },
      }),
      201,
    );
    const blocked = await call(app, clara, 'POST', `${C}/revisions/1/approve`, {
      ifMatch: submitted.version,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({
      code: 'APPROVAL_BLOCKED',
      details: { catalog: K, solo: true, openComments: [{ anchor: { key: 'GC.1.2' } }] },
    });
    const approved = await ok(
      await call(app, clara, 'POST', `${C}/revisions/1/approve`, {
        ifMatch: submitted.version,
        body: { override: { reason: 'Wording is tracked separately; content verified.' } },
      }),
    );
    expect(approved).toMatchObject({ status: 'approved' });
    const full = await ok(await call(app, clara, 'GET', `${C}/revisions/1?content=false`));
    expect(full.approvals[0]).toMatchObject({
      userId: clara.id,
      override: true,
      overrideReason: 'Wording is tracked separately; content verified.',
    });
  });

  it('3. a project with an approved spec subscribes to two groups of the catalog', async () => {
    await ok(
      await call(app, olga, 'POST', '/api/v1/projects', { body: { key, name: 'ISMS portal' } }),
      201,
    );
    await ok(
      await call(app, olga, 'PUT', `${P}/members/${maria.id}`, { body: { role: 'maintainer' } }),
      204,
    );
    await ok(
      await call(app, olga, 'POST', `${P}/specs`, {
        body: {
          title: 'Portal',
          content: {
            requirements: [
              { priority: 'must', text: 'The portal runs an ISMS process with named owners.' },
              { priority: 'should', text: 'Policies are published to all staff.' },
            ],
          },
        },
      }),
      201,
    );
    await ok(await call(app, olga, 'POST', `${P}/specs/SPEC-1/revisions/1/submit`, { ifMatch: 1 }));
    await ok(
      await call(app, maria, 'POST', `${P}/specs/SPEC-1/revisions/1/approve`, { ifMatch: 2 }),
    );
    const sub = await ok(
      await call(app, olga, 'POST', `${P}/subscriptions`, {
        body: { catalog: K, revision: 1, selection: { groups: ['GC.1', 'GC.2'] } },
      }),
      201,
    );
    expect(sub).toMatchObject({ key: `SUB-${K}`, revision: 1 });
    const cov = await ok(await call(app, olga, 'GET', `${P}/compliance/coverage`));
    expect(cov.summary.total).toBeGreaterThan(2);
    expect(cov.summary.unmapped).toBe(cov.summary.total);
  });

  it('4. an agent proposes a mapping via MCP; the control stays unmapped', async () => {
    bot = await createTestAgent(app, olga, key, 'propose', 'claude');
    mcp = new Client({ name: 'compliance-acceptance-agent', version: '1.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(`${mcpBase}/mcp`), {
        requestInit: { headers: bot.headers },
      }),
    );
    const listed = await tool('list_controls', { project: key, catalog: K, status: ['unmapped'] });
    expect(listed.data.controls.map((c: { id: string }) => c.id)).toContain('GC.1.1');
    const p = await tool('propose_mapping', {
      project: key,
      catalog: K,
      control: 'GC.1.1',
      status: 'applicable',
      requirements: ['REQ-1.1'],
      note: 'REQ-1.1 establishes the ISMS process this control asks for.',
    });
    expect(p.texts[0]).toMatch(/NOT a decision/);
    expect(p.data).toMatchObject({ state: 'open', proposedByKind: 'agent', proposedById: bot.id });
    proposalId = p.data.id;
    expect(await control('GC.1.1')).toMatchObject({ status: 'unmapped' });
    // There is no MCP tool to accept it.
    const r = (await mcp.callTool({
      name: 'accept_mapping_proposal',
      arguments: { project: key, id: proposalId },
    })) as ToolResult;
    expect(r.isError).toBe(true);
  });

  it('5. a maintainer accepts the proposal; the task context bundle contains the control', async () => {
    await ok(
      await call(app, olga, 'POST', `${P}/plans`, { body: { spec: 'SPEC-1', title: 'Build' } }),
      201,
    );
    await ok(
      await call(app, olga, 'POST', `${P}/plans/PLAN-1/tasks`, {
        body: {
          title: 'ISMS process',
          description: 'Implement REQ-1.1.',
          requirements: ['REQ-1.1'],
        },
      }),
      201,
    );
    const before = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(before.data).not.toContain('GC.1.1');
    const accepted = await ok(
      await call(app, maria, 'POST', `${P}/mapping-proposals/${proposalId}/accept`),
    );
    expect(accepted).toMatchObject({
      control: 'GC.1.1',
      status: 'applicable',
      requirements: ['REQ-1.1'],
    });
    const bundle = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(bundle.data).toContain('## Controls');
    expect(bundle.data).toContain('GC.1.1');
    expect(bundle.data).toContain('Errichtung und Aufrechterhaltung eines ISMS');
    expect(await control('GC.1.1')).toMatchObject({ status: 'covered' });
  });

  it('6. an approved deviation passes its deadline: the job marks it overdue', async () => {
    const url = `${P}/controls/${K}/GC.1.2/applicability`;
    const d = await ok(
      await call(app, maria, 'PUT', url, {
        body: {
          status: 'deviation',
          requirements: ['REQ-1.1'],
          justification: 'Management sign-off of the ISMS is scheduled for next week.',
          deviation: { owner: maria.id, deadline },
        },
      }),
    );
    expect(d.deviation).toMatchObject({ state: 'proposed', deadline });
    const approved = await ok(
      await call(app, olga, 'POST', `${P}/controls/${K}/GC.1.2/approve-deviation`, {
        ifMatch: d.version,
      }),
    );
    expect(approved.deviation).toMatchObject({ state: 'approved' });
    expect(await control('GC.1.2')).toMatchObject({ status: 'deviation' });

    // The day after the deadline (UTC) the daily job marks it overdue.
    const now = new Date(`${addDays(deadline, 1)}T06:00:00Z`);
    const result = await runDeviationCheck(db, now);
    expect(result.overdue).toBeGreaterThanOrEqual(1);
    const events = await db
      .selectFrom('domain_events as e')
      .innerJoin('projects as p', 'p.id', 'e.project_id')
      .select(['e.type', 'e.payload'])
      .where('p.key', '=', key)
      .where('e.type', '=', 'compliance.deviation_overdue')
      .execute();
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      actor: { kind: 'system' },
      data: { catalog: K, control: 'GC.1.2', deadline },
    });
    const bundle = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(bundle.data).toContain('GC.1.2');
    expect(bundle.data).toContain('OVERDUE');
  });

  it('7. coverage shows the overdue deviation as a gap', async () => {
    const cov = await ok(await call(app, olga, 'GET', `${P}/compliance/coverage`));
    expect(await control('GC.1.2')).toMatchObject({
      status: 'deviation_overdue',
      applicability: { deviation: { state: 'overdue' } },
    });
    expect(cov.summary).toMatchObject({ deviation_overdue: 1, covered: 1 });
    expect(cov.summary.gaps).toBe(cov.summary.unmapped + 1);
    const deviations = await ok(
      await call(app, olga, 'GET', `${P}/controls?status=deviation_overdue`),
    );
    expect(deviations.items.map((c: { id: string }) => c.id)).toEqual(['GC.1.2']);
  });

  it('8. the statement of applicability exports as an OSCAL component definition that validates', async () => {
    const res = await call(app, olga, 'GET', `${P}/compliance/soa?format=oscal`);
    expect(res.statusCode).toBe(200);
    const soa = JSON.parse(res.body) as {
      'component-definition': {
        components: { 'control-implementations': { 'implemented-requirements': unknown[] }[] }[];
      };
    };
    const ajv = new Ajv({ strict: false, allErrors: false });
    addFormats(ajv);
    const validate = ajv.compile(
      JSON.parse(readFileSync(fixture('oscal_component_schema.json'), 'utf8')) as object,
    );
    const valid = validate(soa);
    expect(valid ? [] : validate.errors?.slice(0, 5)).toEqual([]);
    const reqs = soa['component-definition'].components[0]!['control-implementations'][0]![
      'implemented-requirements'
    ] as { 'control-id': string; props?: { name: string; value: string }[] }[];
    const byId = new Map(reqs.map((r) => [r['control-id'], r]));
    const prop = (id: string, name: string) =>
      byId.get(id)?.props?.find((p) => p.name === name)?.value;
    expect(prop('GC.1.1', 'applicability')).toBe('applicable');
    expect(prop('GC.1.2', 'applicability')).toBe('deviation');
    expect(prop('GC.1.2', 'deviation-state')).toBe('overdue');
  });
});
