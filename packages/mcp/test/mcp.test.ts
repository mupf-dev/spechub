import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  acceptMappingProposal,
  approveCatalogRevision,
  approveDeviation,
  approveRevision,
  confirmChatDecision,
  createAgent,
  createAgentToken,
  createCatalog,
  createCatalogRevision,
  createDb,
  createPlan,
  createProject,
  createSpec,
  createTask,
  getCatalogRevision,
  getComplianceCoverage,
  getControl,
  getProject,
  getReview,
  getSpec,
  getWorkspaceSettings,
  grantCatalogMandate,
  grantMandate,
  listChatDecisions,
  revokeCatalogMandate,
  setAgentCatalogScope,
  setApplicability,
  setMember,
  setWorkspaceRole,
  submitCatalogRevision,
  submitRevision,
  saveWorkingAgreement,
  subscribe,
  updateProject,
  updateWorkspaceSettings,
  upsertOidcUser,
  type AgentActor,
  type HumanActor,
  type ServiceContext,
} from '@spechub/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMcpHttpServer, TOOL_NAMES } from '../src/index.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** MCP server integration tests: SDK client over real HTTP, real Postgres (REQ-1.20). */

const db = createDb(inject('databaseUrl'), 4);
const logs: string[] = [];
const server = createMcpHttpServer({
  db,
  log: (level, msg, extra = {}) => logs.push(JSON.stringify({ level, msg, ...extra })),
  allowedOrigins: ['http://localhost:3000'],
});
let base: string;
const uid = () => randomBytes(4).toString('hex');
const key = `M${randomBytes(4).toString('hex').toUpperCase()}`;
const ctx = (actor: HumanActor): ServiceContext => ({ db, actor });

async function human(name: string, workspaceAdmin = false): Promise<HumanActor> {
  const email = `${name.toLowerCase()}-${uid()}@example.test`;
  const row = await upsertOidcUser(db, {
    issuer: 'https://issuer.test',
    subject: `${name}-${uid()}`,
    email,
    displayName: name,
    ...(workspaceAdmin && { bootstrapAdminEmail: email }),
  });
  return {
    kind: 'human',
    userId: row.id,
    displayName: name,
    isWorkspaceAdmin: row.is_workspace_admin,
  };
}

let alice: HumanActor; // project admin
let bob: HumanActor; // maintainer
let carl: HumanActor; // contributor, spec author
let proposeToken: string;
let proposeAgentId: string;
let readToken: string;

async function agentToken(name: string, scope: 'read' | 'propose') {
  const a = await createAgent(ctx(alice), { name, project: key, scope });
  const t = await createAgentToken(ctx(alice), a.id, { name: 'test', expiresInDays: 30 });
  return { id: a.id, token: t.token, tokenId: t.id };
}

beforeAll(async () => {
  [alice, bob, carl] = (await Promise.all(['Alice', 'Bob', 'Carl'].map((n) => human(n)))) as [
    HumanActor,
    HumanActor,
    HumanActor,
  ];
  await createProject(ctx(alice), { key, name: 'MCP' });
  await setMember(ctx(alice), key, bob.userId, 'maintainer');
  await setMember(ctx(alice), key, carl.userId, 'contributor');
  await createSpec(ctx(carl), key, {
    title: 'Checkout',
    content: {
      context: 'Checkout is slow.',
      nonGoals: 'No crypto.',
      requirements: [
        { priority: 'must', text: 'Pay by card', criteria: [{ text: 'Card is charged once' }] },
        { priority: 'should', text: 'Pay by invoice' },
      ],
    },
  });
  await submitRevision(ctx(carl), key, 'SPEC-1', 1, 1);
  await approveRevision(ctx(bob), key, 'SPEC-1', 1, 2);
  await createPlan(ctx(carl), key, { spec: 'SPEC-1', title: 'Build it' });
  await createTask(ctx(carl), key, 'PLAN-1', {
    title: 'Card payment',
    requirements: ['REQ-1.1'],
    criteria: ['AC-1.1.1'],
  });
  await createTask(ctx(carl), key, 'PLAN-1', { title: 'Invoice', requirements: ['REQ-1.2'] });
  const p = await agentToken('claude', 'propose');
  proposeToken = p.token;
  proposeAgentId = p.id;
  readToken = (await agentToken('reader-bot', 'read')).token;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await server.closeMcp();
  await new Promise((r) => server.close(r));
  await db.destroy();
});

async function connect(token: string | null) {
  const client = new Client({ name: 'spechub-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} },
  });
  await client.connect(transport);
  return client;
}

type Result = { content: { type: string; text: string }[]; isError?: boolean };

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as Result;
  const last = r.content.at(-1)!.text;
  let data: unknown = last;
  try {
    data = JSON.parse(last);
  } catch {
    // Markdown or plain text
  }
  // Tool payloads are free-form JSON; tests navigate them like a client would.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { isError: r.isError === true, data: data as any, texts: r.content.map((c) => c.text) };
}

async function ok(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await callTool(client, name, args);
  if (r.isError) throw new Error(`${name} failed: ${JSON.stringify(r.data)}`);
  return r;
}

async function fails(client: Client, name: string, args: Record<string, unknown>, code: string) {
  const r = await callTool(client, name, args);
  expect(r.isError).toBe(true);
  expect(r.data.error).toMatchObject({ code, message: expect.any(String) });
  expect(r.data.error.hint).toEqual(expect.any(String));
  expect(r.data.error.hint.length).toBeGreaterThan(10);
  return r.data.error as { code: string; message: string; hint: string };
}

const rpc = (headers: Record<string, string>) =>
  fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });

describe('HTTP endpoint and auth', () => {
  it('/health and /ready answer without auth', async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
    const ready = await fetch(`${base}/ready`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready' });
  });

  it('missing or invalid bearer -> 401 with WWW-Authenticate: Bearer and a hint', async () => {
    const missing = await rpc({});
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toMatch(/^Bearer\b/);
    expect(await missing.json()).toMatchObject({
      code: 'UNAUTHENTICATED',
      hint: expect.any(String),
    });
    for (const auth of [
      'Bearer sh_aaaaaaaa_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      'Bearer x',
    ]) {
      const bad = await rpc({ authorization: auth });
      expect(bad.status).toBe(401);
      expect(bad.headers.get('www-authenticate')).toMatch(/^Bearer\b.*error="invalid_token"/);
      expect(await bad.json()).toMatchObject({
        code: 'UNAUTHENTICATED',
        hint: 'Token unknown, expired or revoked – ask a project admin for a new token',
      });
    }
    // Human session cookies are not accepted.
    expect((await rpc({ cookie: 'spechub_session=abc' })).status).toBe(401);
    // Security event (REQ-1.37) per presented invalid token, never the token itself.
    const failed = logs
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.event === 'auth.failed');
    expect(failed).toHaveLength(2);
    expect(failed[0]).toMatchObject({
      level: 'warn',
      method: 'agent_token',
      accountId: null,
      reason: 'invalid_token',
    });
    expect(logs.join('\n')).not.toContain('sh_aaaaaaaa_xxxx');
  });

  it('the SDK client fails with HTTP 401 without or with a bad token', async () => {
    for (const token of [null, 'sh_aaaaaaaa_bad']) {
      const err = await connect(token).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as { status?: number }).status).toBe(401);
    }
  });

  it('rejects a foreign Origin with 403', async () => {
    const res = await rpc({ authorization: `Bearer ${proposeToken}`, origin: 'https://evil.test' });
    expect(res.status).toBe(403);
  });

  it('MCP_ALLOWED_HOSTS: other Host headers get 403 (DNS rebinding protection)', async () => {
    const guarded = createMcpHttpServer({ db, log: () => {}, allowedHosts: ['mcp.example.test'] });
    await new Promise<void>((r) => guarded.listen(0, '127.0.0.1', r));
    const port = (guarded.address() as AddressInfo).port;
    const post = (host: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: '/mcp',
            method: 'POST',
            headers: {
              host,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
          },
          (res) => {
            let body = '';
            res.on('data', (c: Buffer) => (body += c.toString()));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on('error', reject);
        req.end('{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}');
      });
    try {
      const evil = await post(`evil.test:${port}`);
      expect(evil.status).toBe(403);
      expect(JSON.parse(evil.body)).toMatchObject({
        code: 'HOST_NOT_ALLOWED',
        hint: expect.any(String),
      });
      expect((await post(`MCP.example.test:${port}`)).status).toBe(401); // host ok, no token
      expect((await post(`127.0.0.1:${port}`)).status).toBe(403);
    } finally {
      await guarded.closeMcp();
      await new Promise((r) => guarded.close(r));
    }
  });

  it('logs are structured and contain neither tokens nor content', async () => {
    const c = await connect(proposeToken);
    await ok(c, 'get_spec', { project: key, spec: 'SPEC-1' });
    await c.close();
    const text = logs.join('\n');
    expect(text).toContain('"msg":"tool call"');
    expect(text).toContain('"tool":"get_spec"');
    expect(text).not.toContain(proposeToken);
    expect(text).not.toContain(proposeToken.split('_')[2]!);
    expect(text).not.toContain('Pay by card');
    for (const line of logs) expect(() => JSON.parse(line)).not.toThrow();
  });
});

describe('tools', () => {
  it('lists exactly the contract tools; none approves or accepts; descriptions say what they do not do', async () => {
    const c = await connect(proposeToken);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.name).not.toMatch(/approve|accept/);
      expect(t.description).toMatch(/\b(not|NOT|never)\b/);
      expect(t.inputSchema.type).toBe('object');
    }
    await c.close();
  });

  it('read token can read but not claim (SCOPE_INSUFFICIENT with hint)', async () => {
    const c = await connect(readToken);
    const projects = await ok(c, 'list_projects');
    expect(projects.data).toEqual([expect.objectContaining({ key, myScope: 'read' })]);
    const e = await fails(c, 'claim_task', { project: key, task: 'TASK-1' }, 'SCOPE_INSUFFICIENT');
    expect(e.hint).toMatch(/propose/);
    await fails(c, 'propose_decision', { project: key, title: 'x' }, 'SCOPE_INSUFFICIENT');
    await c.close();
    // Security event authz.denied (REQ-1.37) with the agent, the permission and the tool.
    const denied = logs
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.event === 'authz.denied');
    expect(denied.at(-1)).toMatchObject({
      actor: { kind: 'agent' },
      permission: 'decision.propose',
      object: 'tool:propose_decision',
      code: 'SCOPE_INSUFFICIENT',
    });
  });

  it('happy path over every tool with a propose token', async () => {
    const c = await connect(proposeToken);
    expect((await ok(c, 'list_projects')).data).toEqual([
      expect.objectContaining({ key, myScope: 'propose' }),
    ]);
    const hits = await ok(c, 'search', { query: 'card', project: key });
    expect(hits.data.map((h: { key: string }) => h.key)).toEqual(
      expect.arrayContaining(['SPEC-1']),
    );

    const spec = await ok(c, 'get_spec', { project: key, spec: 'SPEC-1' });
    expect(spec.data).toMatchObject({
      approved: true,
      spec: { key: 'SPEC-1', revision: { number: 1 } },
    });
    expect(spec.texts).toHaveLength(1);

    const bundle = await ok(c, 'get_context_bundle', { project: key, task: 'TASK-1' });
    expect(bundle.data).toContain('# Context bundle – TASK-1');
    expect(bundle.data).toContain('Pay by card');
    expect(bundle.data).toContain('Card is charged once');
    const specBundle = await ok(c, 'get_context_bundle', { project: key, spec: 'SPEC-1' });
    expect(specBundle.data).toContain('# Context bundle – SPEC-1');

    const mine = await ok(c, 'list_tasks', { project: key });
    expect(mine.data.map((t: { key: string }) => t.key)).toEqual(['TASK-1', 'TASK-2']);

    const claimed = await ok(c, 'claim_task', { project: key, task: 'TASK-1' });
    expect(claimed.data).toMatchObject({
      status: 'in_progress',
      assignee: { kind: 'agent', id: proposeAgentId },
    });
    const ev = await ok(c, 'add_task_evidence', {
      project: key,
      task: 'TASK-1',
      type: 'pr',
      url: 'https://git.example.test/pr/1',
      label: 'PR 1',
    });
    expect(ev.data.evidence).toEqual([expect.objectContaining({ type: 'pr' })]);
    const upd = await ok(c, 'update_task', {
      project: key,
      task: 'TASK-1',
      status: 'in_review',
      notes: 'Done, see PR.',
      expectedVersion: ev.data.version,
    });
    expect(upd.data).toMatchObject({ status: 'in_review', notes: 'Done, see PR.' });

    const adr = await ok(c, 'propose_decision', {
      project: key,
      title: 'Use PSP X',
      decision: 'We use PSP X.',
      requirements: ['REQ-1.1'],
      originTask: 'TASK-1',
    });
    expect(adr.data).toMatchObject({
      key: 'ADR-1',
      status: 'proposed',
      origin: expect.objectContaining({ kind: 'agent', task: 'TASK-1' }),
    });
    expect((await ok(c, 'list_decisions', { project: key })).data).toEqual([
      expect.objectContaining({ key: 'ADR-1', status: 'proposed' }),
    ]);
    expect((await ok(c, 'get_decision', { project: key, decision: 'ADR-1' })).data).toMatchObject({
      decision: 'We use PSP X.',
    });

    const q = await ok(c, 'ask_question', {
      project: key,
      spec: 'SPEC-1',
      anchor: { kind: 'requirement', key: 'REQ-1.2' },
      text: 'Which invoice provider?',
      blocking: true,
    });
    expect(q.data).toMatchObject({ status: 'open', blocking: true, askedByKind: 'agent' });
    await ok(c, 'ask_question', { project: key, task: 'TASK-1', text: 'Retry policy?' });
    const open = await ok(c, 'list_open_questions', { project: key, spec: 'SPEC-1' });
    expect(open.data).toEqual([expect.objectContaining({ text: 'Which invoice provider?' })]);

    // Targeted edits: a new draft based on the approved revision 1.
    const change = await ok(c, 'propose_spec_change', {
      project: key,
      spec: 'SPEC-1',
      edits: [
        { op: 'update_requirement', key: 'REQ-1.1', text: 'Pay by card or wallet' },
        { op: 'add_criterion', requirement: 'REQ-1.1', text: 'Wallet payments work' },
        { op: 'remove_requirement', key: 'REQ-1.2' },
        { op: 'add_requirement', priority: 'could', text: 'Pay later', criteria: ['Shown'] },
        { op: 'set_section', section: 'goals', text: 'Faster checkout.' },
      ],
    });
    expect(change.texts[0]).toMatch(/NOT APPROVED/);
    expect(change.data).toMatchObject({
      revision: { number: 2, status: 'draft', basedOn: 1, authorKind: 'agent' },
      content: {
        goals: 'Faster checkout.',
        requirements: [
          {
            key: 'REQ-1.1',
            text: 'Pay by card or wallet',
            criteria: [
              { key: 'AC-1.1.1', text: 'Card is charged once' },
              { key: 'AC-1.1.2', text: 'Wallet payments work' },
            ],
          },
          { key: 'REQ-1.3', priority: 'could', criteria: [{ key: 'AC-1.3.1' }] },
        ],
      },
    });
    // Default get_spec stays on the approved revision; drafts only explicitly and marked.
    expect(
      (await ok(c, 'get_spec', { project: key, spec: 'SPEC-1' })).data.spec.revision.number,
    ).toBe(1);
    for (const args of [{ revision: 2 }, { include_drafts: true }]) {
      const d = await ok(c, 'get_spec', { project: key, spec: 'SPEC-1', ...args });
      expect(d.texts[0]).toMatch(/^⚠ NOT APPROVED: SPEC-1 revision 2/);
      expect(d.data).toMatchObject({
        approved: false,
        warning: expect.stringMatching(/NOT APPROVED/),
      });
    }

    const rr = await ok(c, 'request_review', {
      project: key,
      spec: 'SPEC-1',
      revision: 2,
      reviewers: [bob.userId],
    });
    expect(rr.data).toMatchObject({ revision: { number: 2, status: 'in_review' } });
    await c.close();
  });

  it('full content proposal and a new spec; errors carry code and hint', async () => {
    const c = await connect(proposeToken);
    const full = await ok(c, 'propose_spec_change', {
      project: key,
      title: 'Refunds',
      content: { requirements: [{ priority: 'must', text: 'Refund in 14 days' }] },
    });
    expect(full.data).toMatchObject({ key: 'SPEC-2', revision: { number: 1, status: 'draft' } });
    await fails(c, 'get_spec', { project: key, spec: 'SPEC-2' }, 'NOT_FOUND');
    await fails(
      c,
      'propose_spec_change',
      { project: key, spec: 'SPEC-1', edits: [{ op: 'remove_requirement', key: 'REQ-1.9' }] },
      'VALIDATION_FAILED',
    );
    await fails(
      c,
      'propose_spec_change',
      {
        project: key,
        spec: 'SPEC-1',
        content: {},
        edits: [{ op: 'remove_requirement', key: 'REQ-1.1' }],
      },
      'VALIDATION_FAILED',
    );
    await fails(c, 'get_spec', { project: key, spec: 'SPEC-99' }, 'NOT_FOUND');
    await fails(c, 'get_context_bundle', { project: key }, 'VALIDATION_FAILED');
    await fails(c, 'ask_question', { project: key, text: 'x' }, 'VALIDATION_FAILED');
    // Task of someone else / done: claim conflicts carry a hint.
    await ok(c, 'claim_task', { project: key, task: 'TASK-2' });
    const other = await connect((await agentToken('other', 'propose')).token);
    const conflict = await fails(other, 'claim_task', { project: key, task: 'TASK-2' }, 'CONFLICT');
    expect(conflict.hint).toMatch(/reassign/);
    const done = await callTool(c, 'update_task', { project: key, task: 'TASK-2', status: 'done' });
    expect(done.isError).toBe(true);
    expect(done.data.error).toMatchObject({
      code: expect.stringMatching(/^(FORBIDDEN|INVALID_TRANSITION)$/),
      hint: expect.any(String),
    });
    // Version conflict.
    await fails(
      c,
      'update_task',
      { project: key, task: 'TASK-2', notes: 'x', expectedVersion: 1 },
      'VERSION_MISMATCH',
    );
    // Default list_tasks hides tasks assigned to others and done tasks.
    expect((await ok(other, 'list_tasks', { project: key })).data).toEqual([]);
    expect(
      (await ok(other, 'list_tasks', { project: key, assignee: 'any' })).data.map(
        (t: { key: string }) => t.key,
      ),
    ).toEqual(['TASK-1', 'TASK-2']);
    // An unknown tool (e.g. an approve attempt) is a tool error in our shape with a hint.
    const approve = await fails(
      c,
      'approve_spec',
      { project: key, spec: 'SPEC-1' },
      'UNKNOWN_TOOL',
    );
    expect(approve.hint).toMatch(/humans only.*request_review/);
    const typo = await fails(c, 'get_specs', {}, 'UNKNOWN_TOOL');
    expect(typo.hint).toContain('get_spec');
    expect(typo.hint).toContain('list_tasks');
    // Schema validation errors of the SDK are mapped as well.
    const invalid = await fails(c, 'get_spec', { project: 42 }, 'VALIDATION_FAILED');
    expect(invalid.hint).toMatch(/input schema of get_spec/);
    expect(invalid.message).toMatch(/project|spec/);
    await other.close();
    await c.close();
  });
});

describe('record_human_decision (REQ-1.29, ADR-21)', () => {
  it('confirm mode: recorded as pending; the human confirms in SpecHub', async () => {
    const s = await createSpec(ctx(carl), key, {
      title: 'Refunds',
      content: { requirements: [{ priority: 'must', text: 'Refund by card' }] },
    });
    await submitRevision(ctx(carl), key, s.key, 1, 1);
    const c = await connect(proposeToken);
    // Unknown approve-like tools point to record_human_decision when the project allows it.
    const approve = await fails(c, 'approve_spec', { project: key, spec: s.key }, 'UNKNOWN_TOOL');
    expect(approve.hint).toMatch(/humans only.*record_human_decision/);
    const r = await ok(c, 'record_human_decision', {
      project: key,
      humanUserId: bob.userId,
      action: 'approve_revision',
      target: { spec: s.key, revision: 1 },
      quote: 'Ja, Refunds abnehmen.',
    });
    expect(r.texts[0]).toMatch(/PENDING.*must confirm it in SpecHub/);
    expect(r.data).toMatchObject({
      status: 'pending',
      mode: 'confirm',
      agent: { id: proposeAgentId, name: 'claude' },
      quote: 'Ja, Refunds abnehmen.',
    });
    // Missing quote / wrong target are validation errors with hints.
    await fails(
      c,
      'record_human_decision',
      {
        project: key,
        humanUserId: bob.userId,
        action: 'approve_revision',
        target: { spec: s.key },
      },
      'VALIDATION_FAILED',
    );
    const pending = await listChatDecisions(ctx(bob), { status: 'pending' });
    expect(pending.map((p) => p.id)).toContain(r.data.id);
    await confirmChatDecision(ctx(bob), r.data.id);
    const after = await getSpec(ctx(bob), key, s.key, { revision: 1 });
    expect(after.revision.status).toBe('approved');
    expect(after.revision.approvals[0]!.viaChat).toMatchObject({ quote: 'Ja, Refunds abnehmen.' });
    await c.close();
  });

  it('delegation mode: applied at once under a mandate; refused without one', async () => {
    const s = await createSpec(ctx(carl), key, {
      title: 'Vouchers',
      content: { requirements: [{ priority: 'must', text: 'Vouchers' }] },
    });
    await submitRevision(ctx(carl), key, s.key, 1, 1);
    const p = await getProject(ctx(alice), key);
    await updateProject(
      ctx(alice),
      key,
      { approvalMode: 'solo', chatDecisions: 'delegation' },
      p.version,
    );
    const c = await connect(proposeToken);
    const args = {
      project: key,
      humanUserId: bob.userId,
      action: 'approve_revision',
      target: { spec: s.key, revision: 1 },
      quote: 'Vouchers freigeben.',
    };
    const refused = await fails(c, 'record_human_decision', args, 'FORBIDDEN');
    expect(refused.hint).toMatch(/mandate/);
    await grantMandate(ctx(bob), key, {
      agentId: proposeAgentId,
      actions: ['approve_revision'],
      expiresInDays: 1,
    });
    const r = await ok(c, 'record_human_decision', args);
    expect(r.texts[0]).toMatch(/^Applied/);
    expect(r.data).toMatchObject({ status: 'applied', mode: 'delegation' });
    expect((await getSpec(ctx(bob), key, s.key, { revision: 1 })).revision).toMatchObject({
      status: 'approved',
      approvedBy: ['Bob'],
    });
    const p2 = await getProject(ctx(alice), key);
    await updateProject(
      ctx(alice),
      key,
      { approvalMode: 'team', chatDecisions: 'confirm' },
      p2.version,
    );
    await c.close();
  });
});

describe('compliance catalogs (REQ-2.16, REQ-2.2, REQ-2.15)', () => {
  let wsAdmin: HumanActor;
  let cm: HumanActor; // compliance manager, author of revision 1
  let cm2: HumanActor; // compliance manager, approver
  let catKey: string;
  let bot: { id: string; token: string; tokenId: string }; // catalog scope propose
  let reader: { id: string; token: string; tokenId: string }; // catalog scope read
  let noScope: { id: string; token: string; tokenId: string }; // no catalog scope

  async function setWorkspace(s: {
    catalogApprovalMode?: 'team' | 'solo';
    catalogChatDecisions?: 'off' | 'confirm' | 'delegation';
  }) {
    const cur = await getWorkspaceSettings(ctx(wsAdmin));
    return updateWorkspaceSettings(ctx(wsAdmin), s, cur.version);
  }

  /** Agent proposes a statement change and requests the review; returns the revision number. */
  async function proposeAndSubmit(c: Client, statement: string) {
    const p = await ok(c, 'propose_catalog_change', {
      catalog: catKey,
      note: 'Clarify',
      edits: [{ op: 'update_control', id: 'A.8.24', statement }],
    });
    const n = p.data.revision.number as number;
    await ok(c, 'request_review', { catalog: catKey, revision: n });
    return n;
  }

  beforeAll(async () => {
    wsAdmin = await human('Wanda', true);
    [cm, cm2] = await Promise.all([human('Clara'), human('Conny')]);
    await setWorkspaceRole(ctx(wsAdmin), cm.userId, 'compliance_manager', true);
    await setWorkspaceRole(ctx(wsAdmin), cm2.userId, 'compliance_manager', true);
    await setWorkspace({ catalogApprovalMode: 'team', catalogChatDecisions: 'confirm' });
    catKey = `K${randomBytes(4).toString('hex').toUpperCase()}`;
    await createCatalog(ctx(cm), {
      key: catKey,
      title: 'Test controls',
      kind: 'external',
      source: { publisher: 'Test Institute', edition: '2026', licence: 'CC-BY-4.0' },
    });
    const r = await createCatalogRevision(ctx(cm), catKey, {
      document: {
        metadata: { title: 'Test controls', version: '2026' },
        groups: [
          {
            id: 'A.8',
            title: 'Technological controls',
            controls: [
              { id: 'A.8.24', title: 'Use of cryptography', statement: 'Rules for cryptography.' },
              {
                id: 'A.8.25',
                title: 'Secure development',
                statement: 'Develop securely.',
                controls: [{ id: 'A.8.25.1', title: 'Code review', statement: 'Review code.' }],
              },
              { id: 'A.8.26', title: 'Old', statement: 'Gone.', withdrawn: true },
            ],
          },
          { id: 'B', title: 'Other', controls: [{ id: 'B.1', title: 'Other control' }] },
        ],
      },
    });
    await submitCatalogRevision(ctx(cm), catKey, 1, r.version);
    await approveCatalogRevision(ctx(cm2), catKey, 1, r.version + 1);
    [bot, reader, noScope] = await Promise.all([
      agentToken('cat-bot', 'propose'),
      agentToken('cat-reader', 'propose'),
      agentToken('cat-none', 'propose'),
    ]);
    await setAgentCatalogScope(ctx(cm), bot.id, catKey, 'propose');
    await setAgentCatalogScope(ctx(cm), reader.id, null, 'read');
  });

  afterAll(async () => {
    await setWorkspace({ catalogChatDecisions: 'confirm' });
    await setWorkspace({ catalogApprovalMode: 'team' });
  });

  it('list_controls / get_control: approved revision with source and licence (read scope)', async () => {
    const c = await connect(reader.token);
    const list = await ok(c, 'list_controls', { catalog: catKey });
    expect(list.texts).toHaveLength(1);
    expect(list.data).toMatchObject({ catalog: catKey, revision: 1, approved: true, total: 4 });
    expect(list.data.controls.map((x: { id: string }) => x.id)).toEqual([
      'A.8.24',
      'A.8.25',
      'A.8.25.1',
      'B.1',
    ]);
    expect(list.data.controls[0]).not.toHaveProperty('statement');
    const all = await ok(c, 'list_controls', { catalog: catKey, include_withdrawn: true });
    expect(all.data.total).toBe(5);
    const group = await ok(c, 'list_controls', { catalog: catKey, group: 'B', limit: 1 });
    expect(group.data).toMatchObject({ total: 1, nextOffset: null, controls: [{ id: 'B.1' }] });
    const paged = await ok(c, 'list_controls', { catalog: catKey, limit: 2, offset: 1 });
    expect(paged.data).toMatchObject({ offset: 1, nextOffset: 3 });
    await fails(c, 'list_controls', { catalog: catKey, group: 'Z' }, 'NOT_FOUND');

    const ctl = await ok(c, 'get_control', { catalog: catKey, control: 'A.8.25' });
    expect(ctl.data).toMatchObject({
      approved: true,
      catalog: catKey,
      revision: 1,
      revisionStatus: 'approved',
      source: { publisher: 'Test Institute', edition: '2026', licence: 'CC-BY-4.0' },
      control: { id: 'A.8.25', title: 'Secure development', statement: 'Develop securely.' },
      groups: [{ id: 'A.8' }],
      children: ['A.8.25.1'],
    });
    const missing = await fails(
      c,
      'get_control',
      { catalog: catKey, control: 'a.8.25' },
      'NOT_FOUND',
    );
    expect(missing.hint).toMatch(/case-sensitive/);
    await fails(c, 'get_control', { catalog: 'NOPE', control: 'A.8.25' }, 'NOT_FOUND');
    await c.close();
  });

  it('catalog scopes: none → FORBIDDEN, read → no proposals (SCOPE_INSUFFICIENT)', async () => {
    const none = await connect(noScope.token);
    const e = await fails(none, 'get_control', { catalog: catKey, control: 'A.8.24' }, 'FORBIDDEN');
    expect(e.hint).toMatch(/compliance manager/);
    await fails(none, 'list_controls', { catalog: catKey }, 'FORBIDDEN');
    await none.close();
    const c = await connect(reader.token);
    const s = await fails(
      c,
      'propose_catalog_change',
      {
        catalog: catKey,
        note: 'x',
        edits: [{ op: 'update_control', id: 'A.8.24', statement: 'y' }],
      },
      'SCOPE_INSUFFICIENT',
    );
    expect(s.hint).toMatch(/propose/);
    await c.close();
  });

  it('AC-2.16.1: propose_catalog_change creates a draft, the approved revision is unchanged, the result hints request_review', async () => {
    const c = await connect(bot.token);
    const p = await ok(c, 'propose_catalog_change', {
      catalog: catKey,
      note: 'Name the key lengths',
      edits: [
        {
          op: 'update_control',
          id: 'A.8.24',
          statement: 'Rules for cryptography, incl. key lengths.',
        },
      ],
    });
    expect(p.texts[0]).toMatch(/DRAFT \(NOT APPROVED\).*request_review/);
    expect(p.data.revision).toMatchObject({
      catalog: catKey,
      number: 2,
      status: 'draft',
      basedOn: 1,
      authorKind: 'agent',
      authorId: bot.id,
      note: 'Name the key lengths',
    });
    expect(p.data.revision).not.toHaveProperty('controls');
    expect(p.data.changes.controls).toEqual([
      expect.objectContaining({ id: 'A.8.24', change: 'changed' }),
    ]);
    // The draft has the change; the approved revision does not.
    const approved = await getControl(ctx(cm), catKey, 'A.8.24');
    expect(approved).toMatchObject({
      revision: 1,
      control: { statement: 'Rules for cryptography.' },
    });
    expect((await getControl(ctx(cm), catKey, 'A.8.24', { revision: 2 })).control.statement).toBe(
      'Rules for cryptography, incl. key lengths.',
    );
    expect((await ok(c, 'get_control', { catalog: catKey, control: 'A.8.24' })).data.revision).toBe(
      1,
    );
    for (const args of [{ revision: 2 }, { include_drafts: true }]) {
      const d = await ok(c, 'get_control', { catalog: catKey, control: 'A.8.24', ...args });
      expect(d.texts[0]).toMatch(/^⚠ NOT APPROVED: .* revision 2 has status "draft"/);
      expect(d.data).toMatchObject({
        approved: false,
        control: { statement: 'Rules for cryptography, incl. key lengths.' },
      });
    }
    const l = await ok(c, 'list_controls', { catalog: catKey, revision: 2 });
    expect(l.texts[0]).toMatch(/NOT APPROVED/);
    expect(l.data.approved).toBe(false);
    // Base check and edit validation carry hints.
    await fails(
      c,
      'propose_catalog_change',
      {
        catalog: catKey,
        basedOn: 2,
        note: 'x',
        edits: [{ op: 'update_control', id: 'A.8.24', title: 'x' }],
      },
      'BASE_OUTDATED',
    );
    await fails(
      c,
      'propose_catalog_change',
      { catalog: catKey, note: 'x', edits: [{ op: 'remove_control', id: 'A.8.25' }] },
      'CONFLICT',
    );
    await fails(
      c,
      'propose_catalog_change',
      { catalog: catKey, edits: [{ op: 'update_control', id: 'A.8.24', title: 'x' }] },
      'VALIDATION_FAILED',
    );

    // request_review for the catalog draft.
    const rr = await ok(c, 'request_review', { catalog: catKey, revision: 2 });
    expect(rr.texts[0]).toMatch(/in review\. A compliance manager approves it/);
    expect(rr.data).toMatchObject({ catalog: catKey, number: 2, status: 'in_review' });
    const again = await fails(
      c,
      'request_review',
      { catalog: catKey, revision: 2 },
      'INVALID_TRANSITION',
    );
    expect(again.hint).toMatch(/compliance manager/);
    await fails(
      c,
      'request_review',
      { project: key, catalog: catKey, revision: 2 },
      'VALIDATION_FAILED',
    );
    await fails(c, 'request_review', { revision: 2 }, 'VALIDATION_FAILED');
    await c.close();
    // Revision 1 is still the approved one.
    expect((await getCatalogRevision(ctx(cm), catKey)).number).toBe(1);
  });

  it('AC-2.2.1: agents cannot approve a catalog revision (HUMAN_APPROVAL_REQUIRED; MCP: no approve tool, hint request_review)', async () => {
    const agent: AgentActor = {
      kind: 'agent',
      agentId: bot.id,
      tokenId: bot.tokenId,
      displayName: 'cat-bot',
    };
    const err = (await approveCatalogRevision({ db, actor: agent }, catKey, 2, 2).catch(
      (e: unknown) => e,
    )) as { code?: string; hint?: string };
    expect(err).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED' });
    expect(err.hint).toMatch(/request_review/);

    const c = await connect(bot.token);
    const { tools } = await c.listTools();
    expect(tools.filter((t) => /approve/.test(t.name))).toEqual([]);
    const e = await fails(
      c,
      'approve_catalog_revision',
      { catalog: catKey, revision: 2 },
      'UNKNOWN_TOOL',
    );
    expect(e.hint).toMatch(/compliance managers only.*request_review.*\{catalog, revision\}/);
    // confirm mode and catalog scope propose: the hint also names record_human_decision.
    expect(e.hint).toMatch(
      /record_human_decision \(action catalog\.approve.*confirms it in SpecHub/,
    );
    const r = await connect(reader.token);
    const readHint = await fails(r, 'approve_catalog', { catalog: catKey }, 'UNKNOWN_TOOL');
    expect(readHint.hint).toMatch(/compliance managers only/);
    expect(readHint.hint).not.toMatch(/record_human_decision/);
    const dev = await fails(r, 'approve_deviation', { project: key }, 'UNKNOWN_TOOL');
    expect(dev.hint).toMatch(/Deviations are approved by humans only/);
    await r.close();
    await c.close();
    expect((await getCatalogRevision(ctx(cm), catKey, 2)).status).toBe('in_review');
  });

  it('AC-2.15.1: confirm mode – recorded catalog approval stays pending until the compliance manager confirms', async () => {
    const c = await connect(bot.token);
    const args = {
      humanUserId: cm2.userId,
      action: 'catalog.approve',
      target: { catalog: catKey, revision: 2 },
      quote: 'Ja, Revision 2 freigeben.',
    };
    await fails(c, 'record_human_decision', { ...args, project: key }, 'VALIDATION_FAILED');
    await fails(
      c,
      'record_human_decision',
      { ...args, action: 'approve_revision', target: { spec: 'SPEC-1', revision: 1 } },
      'VALIDATION_FAILED',
    );
    const notCm = await fails(
      c,
      'record_human_decision',
      { ...args, humanUserId: bob.userId },
      'FORBIDDEN',
    );
    expect(notCm.hint).toMatch(/compliance managers/);
    const reader2 = await connect(reader.token);
    await fails(reader2, 'record_human_decision', args, 'SCOPE_INSUFFICIENT');
    await reader2.close();

    const r = await ok(c, 'record_human_decision', args);
    expect(r.texts[0]).toMatch(/PENDING.*catalog\.approve.*must confirm it in SpecHub/);
    expect(r.data).toMatchObject({
      status: 'pending',
      mode: 'confirm',
      action: 'catalog.approve',
      project: null,
      target: { catalog: catKey, revision: 2 },
      agent: { id: bot.id },
      quote: 'Ja, Revision 2 freigeben.',
    });
    await fails(c, 'record_human_decision', args, 'CONFLICT');
    expect((await getCatalogRevision(ctx(cm), catKey, 2)).status).toBe('in_review');
    await confirmChatDecision(ctx(cm2), r.data.id);
    const after = await getCatalogRevision(ctx(cm), catKey, 2);
    expect(after).toMatchObject({ status: 'approved', approvedBy: ['Conny'] });
    expect(after.approvals[0]!.viaChat).toMatchObject({ quote: 'Ja, Revision 2 freigeben.' });
    await c.close();
  });

  it('AC-2.15.2: delegation – applied at once under a catalog mandate, audited with human, agent, token and quote', async () => {
    await setWorkspace({ catalogApprovalMode: 'solo', catalogChatDecisions: 'delegation' });
    const c = await connect(bot.token);
    const n = await proposeAndSubmit(c, 'Rules for cryptography, reviewed yearly.');
    const args = {
      humanUserId: cm.userId,
      action: 'catalog.approve',
      target: { catalog: catKey, revision: n },
      quote: 'Passt, freigeben.',
    };
    const refused = await fails(c, 'record_human_decision', args, 'FORBIDDEN');
    expect(refused.hint).toMatch(/mandate/);
    const hint = await fails(c, 'approve_catalog_revision', { catalog: catKey }, 'UNKNOWN_TOOL');
    expect(hint.hint).toMatch(/record_human_decision/);
    expect(hint.hint).not.toMatch(/confirms it in SpecHub/);
    const m = await grantCatalogMandate(ctx(cm), { agentId: bot.id, expiresInDays: 1 });
    const r = await ok(c, 'record_human_decision', args);
    expect(r.texts[0]).toMatch(/^Applied: catalog\.approve/);
    expect(r.data).toMatchObject({ status: 'applied', mode: 'delegation' });
    expect(await getCatalogRevision(ctx(cm2), catKey, n)).toMatchObject({
      status: 'approved',
      approvedBy: ['Clara'],
    });
    const audit = await db
      .selectFrom('audit_log')
      .selectAll()
      .where('object_id', '=', `CATALOG/${catKey}/r${n}`)
      .where('action', '=', 'catalog.revision_approved')
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_kind: 'human', actor_user_id: cm.userId });
    expect(audit.after).toMatchObject({
      via: 'chat',
      chatMode: 'delegation',
      decidedBy: { userId: cm.userId },
      recordedBy: { agentId: bot.id, tokenId: bot.tokenId },
      quote: 'Passt, freigeben.',
    });
    // The previous approved revision is superseded; the default read follows the new one.
    expect((await ok(c, 'get_control', { catalog: catKey, control: 'A.8.24' })).data).toMatchObject(
      { revision: n, control: { statement: 'Rules for cryptography, reviewed yearly.' } },
    );
    await revokeCatalogMandate(ctx(cm), m.id);
    await c.close();
  });
});

describe('project compliance (REQ-2.16, REQ-2.10, REQ-2.12, REQ-2.13, REQ-2.15)', () => {
  let cm: HumanActor; // compliance manager, catalog author
  let cm2: HumanActor; // compliance manager, approver
  let cat: string;
  let dev: { id: string; token: string; tokenId: string }; // project scope propose, no catalog scope
  let carlEmail: string;
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const ids = (controls: { id: string }[]) => controls.map((x) => x.id);

  beforeAll(async () => {
    const admin = await human('Walter', true);
    [cm, cm2] = await Promise.all([human('Cora'), human('Cleo')]);
    await setWorkspaceRole(ctx(admin), cm.userId, 'compliance_manager', true);
    await setWorkspaceRole(ctx(admin), cm2.userId, 'compliance_manager', true);
    cat = `P${randomBytes(4).toString('hex').toUpperCase()}`;
    await createCatalog(ctx(cm), {
      key: cat,
      title: 'Project controls',
      kind: 'internal',
      source: { publisher: 'Security team', licence: 'internal' },
    });
    const r = await createCatalogRevision(ctx(cm), cat, {
      document: {
        metadata: { title: 'Project controls', version: '1' },
        groups: [
          {
            id: 'ORG',
            title: 'Organisation',
            controls: [{ id: 'ORG.1', title: 'Hosting', statement: 'Host on the company forge.' }],
          },
          {
            id: 'A',
            title: 'Application',
            controls: [
              { id: 'A.1', title: 'Encryption', statement: 'Encrypt card data at rest.' },
              { id: 'A.2', title: 'Patching', statement: 'Patch within 30 days.' },
              { id: 'A.3', title: 'Printing', statement: 'Printed copies are shredded.' },
            ],
          },
        ],
      },
    });
    await submitCatalogRevision(ctx(cm), cat, 1, r.version);
    await approveCatalogRevision(ctx(cm2), cat, 1, r.version + 1);
    await subscribe(ctx(bob), key, { catalog: cat, revision: 1 });
    await setApplicability(ctx(bob), key, cat, 'ORG.1', { status: 'applicable', scope: 'project' });
    await setApplicability(ctx(bob), key, cat, 'A.1', {
      status: 'applicable',
      requirements: ['REQ-1.1'],
    });
    await setApplicability(ctx(bob), key, cat, 'A.2', {
      status: 'deviation',
      justification: 'Vendor fix pending.',
      deviation: { owner: carl.userId, deadline: inDays(100) },
    });
    dev = await agentToken('compliance-bot', 'propose');
    carlEmail = (
      await db
        .selectFrom('users')
        .select('email')
        .where('id', '=', carl.userId)
        .executeTakeFirstOrThrow()
    ).email!;
  });

  it('list_controls with project: subscribed controls with applicability, filters and paging (project scope only)', async () => {
    const c = await connect(dev.token);
    const l = await ok(c, 'list_controls', { project: key });
    expect(l.texts).toHaveLength(1);
    expect(l.data).toMatchObject({
      project: key,
      subscriptions: [
        { catalog: cat, revision: 1, latestApproved: 1, upgradeAvailable: false, controlCount: 4 },
      ],
      total: 4,
      nextOffset: null,
    });
    const byId = Object.fromEntries(
      (l.data.controls as { id: string }[]).map((x) => [x.id, x]),
    ) as Record<string, unknown>;
    expect(byId['ORG.1']).toMatchObject({
      catalog: cat,
      revision: 1,
      status: 'project_wide',
      stale: false,
      applicability: { status: 'applicable', scope: 'project', requirements: [] },
    });
    expect(byId['A.1']).toMatchObject({
      status: 'covered',
      applicability: { status: 'applicable', scope: 'requirements', requirements: ['REQ-1.1'] },
      tasks: expect.arrayContaining(['TASK-1']),
    });
    expect(byId['A.2']).toMatchObject({
      status: 'proposed_deviation',
      applicability: {
        status: 'deviation',
        justification: 'Vendor fix pending.',
        deviation: {
          owner: { userId: carl.userId, label: 'Carl' },
          deadline: inDays(100),
          state: 'proposed',
          approvedBy: [],
        },
      },
    });
    expect(byId['A.3']).toMatchObject({ status: 'unmapped', applicability: null });
    expect(byId['A.3']).not.toHaveProperty('statement');

    expect(
      ids((await ok(c, 'list_controls', { project: key, status: ['unmapped'] })).data.controls),
    ).toEqual(['A.3']);
    expect(
      ids((await ok(c, 'list_controls', { project: key, requirement: 'REQ-1.1' })).data.controls),
    ).toEqual(['A.1']);
    expect(
      ids((await ok(c, 'list_controls', { project: key, scope: 'project' })).data.controls),
    ).toEqual(['ORG.1']);
    const paged = await ok(c, 'list_controls', { project: key, catalog: cat, offset: 1, limit: 2 });
    expect(paged.data).toMatchObject({ total: 4, offset: 1, nextOffset: 3 });
    expect(paged.data.controls).toHaveLength(2);

    await fails(c, 'list_controls', { project: key, catalog: 'NOPE' }, 'NOT_FOUND');
    await fails(c, 'list_controls', { project: key, group: 'A' }, 'VALIDATION_FAILED');
    await fails(c, 'list_controls', { catalog: cat, status: ['unmapped'] }, 'VALIDATION_FAILED');
    const none = await fails(c, 'list_controls', {}, 'VALIDATION_FAILED');
    expect(none.hint).toMatch(/list_catalogs/);
    // The catalog outline needs a catalog scope; the project view does not.
    await fails(c, 'list_controls', { catalog: cat }, 'FORBIDDEN');
    await c.close();
    // Read agents read the project view as well.
    const r = await connect(readToken);
    expect((await ok(r, 'list_controls', { project: key })).data.total).toBe(4);
    await r.close();
  });

  it('get_control with project: subscribed text plus applicability, mappings, deviation and open proposals', async () => {
    const c = await connect(dev.token);
    const g = await ok(c, 'get_control', { project: key, catalog: cat, control: 'A.2' });
    expect(g.texts[0]).toMatch(/proposed, NOT APPROVED: the control applies/);
    expect(g.data).toMatchObject({
      approved: true,
      catalog: cat,
      revision: 1,
      source: { publisher: 'Security team', licence: 'internal' },
      control: { id: 'A.2', statement: 'Patch within 30 days.' },
      project: {
        key,
        subscribedRevision: 1,
        subscribed: true,
        status: 'proposed_deviation',
        applicability: { status: 'deviation', deviation: { state: 'proposed' } },
        proposals: [],
      },
    });
    const m = await ok(c, 'get_control', { project: key, catalog: cat, control: 'A.1' });
    expect(m.texts).toHaveLength(1);
    expect(m.data.project).toMatchObject({
      status: 'covered',
      applicability: { requirements: ['REQ-1.1'] },
      tasks: expect.arrayContaining(['TASK-1']),
    });
    // Without project (or with another revision) a catalog scope is needed.
    await fails(c, 'get_control', { catalog: cat, control: 'A.1' }, 'FORBIDDEN');
    // Controls outside the subscription (or unknown ones) need catalog read access as well.
    await fails(c, 'get_control', { project: key, catalog: cat, control: 'A.9' }, 'FORBIDDEN');
    await c.close();
  });

  it('AC-2.16.2: propose_mapping creates a proposal; the control stays unmapped until a human accepts it', async () => {
    const c = await connect(dev.token);
    const p = await ok(c, 'propose_mapping', {
      project: key,
      catalog: cat,
      control: 'A.3',
      status: 'not_applicable',
      justification: 'Nothing is printed.',
      note: 'The product has no print feature.',
    });
    expect(p.texts[0]).toMatch(
      /OPEN, NOT a decision.*stays "unmapped" in coverage until a maintainer accepts.*Tell the human/,
    );
    expect(p.data).toMatchObject({
      project: key,
      catalog: cat,
      control: 'A.3',
      state: 'open',
      proposed: { status: 'not_applicable', justification: 'Nothing is printed.' },
      note: 'The product has no print feature.',
      proposedByKind: 'agent',
      proposedById: dev.id,
    });
    const l = await ok(c, 'list_controls', { project: key, status: ['unmapped'] });
    expect(l.data.controls).toEqual([
      expect.objectContaining({
        id: 'A.3',
        status: 'unmapped',
        applicability: null,
        openProposals: 1,
      }),
    ]);
    expect((await getComplianceCoverage(ctx(bob), key)).summary.unmapped).toBe(1);
    const g = await ok(c, 'get_control', { project: key, catalog: cat, control: 'A.3' });
    expect(g.data.project).toMatchObject({
      status: 'unmapped',
      proposals: [{ id: p.data.id, state: 'open' }],
    });

    // Validation: rules of the decision apply to proposals (AC-2.13.1), note is required.
    const v = await fails(
      c,
      'propose_mapping',
      {
        project: key,
        catalog: cat,
        control: 'A.3',
        status: 'deviation',
        justification: 'Later.',
        note: 'x',
      },
      'VALIDATION_FAILED',
    );
    expect(JSON.stringify(v)).toMatch(/deviation\.owner/);
    await fails(
      c,
      'propose_mapping',
      { project: key, catalog: cat, control: 'A.3', status: 'not_applicable', note: 'x' },
      'VALIDATION_FAILED',
    );
    await fails(
      c,
      'propose_mapping',
      { project: key, catalog: cat, control: 'A.3', status: 'applicable', scope: 'project' },
      'VALIDATION_FAILED',
    );
    await fails(
      c,
      'propose_mapping',
      {
        project: key,
        catalog: cat,
        control: 'A.3',
        status: 'applicable',
        requirements: ['REQ-9.9'],
        note: 'x',
      },
      'VALIDATION_FAILED',
    );
    // Deviation owner by e-mail (must be a project member).
    const d = await ok(c, 'propose_mapping', {
      project: key,
      catalog: cat,
      control: 'A.1',
      status: 'deviation',
      requirements: ['REQ-1.1'],
      justification: 'Key management arrives in Q3.',
      deviation: { ownerEmail: carlEmail.toUpperCase(), deadline: inDays(60) },
      note: 'Encryption at rest is not ready yet.',
    });
    expect(d.texts[0]).toMatch(
      /deviation until .*stays "covered".*takes effect only when the humans/,
    );
    expect(d.data.proposed.deviation).toMatchObject({ owner: carl.userId, deadline: inDays(60) });
    await fails(
      c,
      'propose_mapping',
      {
        project: key,
        catalog: cat,
        control: 'A.1',
        status: 'deviation',
        justification: 'x',
        deviation: {
          ownerEmail: cm.displayName.toLowerCase() + '@nowhere.test',
          deadline: inDays(60),
        },
        note: 'x',
      },
      'VALIDATION_FAILED',
    );
    await c.close();
    // Read agents cannot propose.
    const r = await connect(readToken);
    await fails(
      r,
      'propose_mapping',
      {
        project: key,
        catalog: cat,
        control: 'A.3',
        status: 'not_applicable',
        justification: 'x',
        note: 'x',
      },
      'SCOPE_INSUFFICIENT',
    );
    await r.close();

    // The human accepts: now the decision exists.
    await acceptMappingProposal(ctx(bob), key, p.data.id);
    const c2 = await connect(dev.token);
    const after = await ok(c2, 'list_controls', { project: key, catalog: cat });
    expect(after.data.controls.find((x: { id: string }) => x.id === 'A.3')).toMatchObject({
      status: 'not_applicable',
      openProposals: 0,
      applicability: { status: 'not_applicable', justification: 'Nothing is printed.' },
    });
    // The accept/approve attempt over MCP has no tool.
    const acc = await fails(c2, 'accept_mapping_proposal', { project: key }, 'UNKNOWN_TOOL');
    expect(acc.hint).toMatch(/maintainers only.*propose_mapping/);
    await c2.close();
  });

  it('AC-2.10.1, AC-2.12.1: get_context_bundle over MCP lists mapped and project-wide controls with text', async () => {
    const c = await connect(readToken);
    const t1 = await ok(c, 'get_context_bundle', { project: key, task: 'TASK-1' });
    const md = t1.data as string;
    expect(md).toContain('## Controls');
    expect(md).toContain(`### ${cat} A.1 – Encryption`);
    expect(md).toContain(`Catalog ${cat}, revision 1`);
    expect(md).toContain('Encrypt card data at rest.');
    expect(md).toContain(`### Project-wide: ${cat} ORG.1 – Hosting`);
    expect(md).not.toContain('A.3');
    // AC-2.12.1: a task whose requirement maps to no control still gets project-wide controls.
    const t2 = (await ok(c, 'get_context_bundle', { project: key, task: 'TASK-2' })).data as string;
    expect(t2).toContain(
      `### Project-wide: ${cat} ORG.1 – Hosting\n\nCatalog ${cat}, revision 1 · project-wide\n\nHost on the company forge.`,
    );
    expect(t2).not.toContain('Encrypt card data');
    await c.close();
  });

  it('AC-2.13.3, REQ-2.15: agents never approve deviations; a chat decision is pending until the human confirms', async () => {
    const agent: AgentActor = {
      kind: 'agent',
      agentId: dev.id,
      tokenId: dev.tokenId,
      displayName: 'compliance-bot',
    };
    const a2 = await getControl(ctx(bob), cat, 'A.2', { project: key });
    const err = (await approveDeviation(
      { db, actor: agent },
      key,
      cat,
      'A.2',
      a2.project!.applicability!.version,
    ).catch((e: unknown) => e)) as { code?: string };
    expect(err).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED' });

    const c = await connect(dev.token);
    const { tools } = await c.listTools();
    expect(tools.filter((t) => /approve|accept/.test(t.name))).toEqual([]);
    const hint = await fails(
      c,
      'approve_deviation',
      { project: key, catalog: cat },
      'UNKNOWN_TOOL',
    );
    expect(hint.hint).toMatch(/Deviations are approved by humans only.*propose_mapping/);
    expect(hint.hint).toMatch(
      /record_human_decision \(action deviation\.approve, project, target \{catalog, control\}\).*confirms it in SpecHub/,
    );
    const args = {
      project: key,
      humanUserId: bob.userId,
      action: 'deviation.approve',
      target: { catalog: cat, control: 'A.2' },
      quote: 'Ja, die Abweichung bei A.2 ist ok.',
    };
    // Carl (contributor, and the owner) may not approve the deviation.
    await fails(c, 'record_human_decision', { ...args, humanUserId: carl.userId }, 'FORBIDDEN');
    await fails(c, 'record_human_decision', { ...args, project: undefined }, 'VALIDATION_FAILED');
    await fails(
      c,
      'record_human_decision',
      { ...args, target: { catalog: cat, control: 'A.3' } },
      'NOT_FOUND',
    );
    const r = await ok(c, 'record_human_decision', args);
    expect(r.texts[0]).toMatch(/PENDING.*deviation\.approve on deviation of .* A\.2.*must confirm/);
    expect(r.data).toMatchObject({
      status: 'pending',
      action: 'deviation.approve',
      project: key,
      target: { catalog: cat, control: 'A.2' },
    });
    // Pending: no effect yet.
    expect(
      (await ok(c, 'get_control', { project: key, catalog: cat, control: 'A.2' })).data.project
        .status,
    ).toBe('proposed_deviation');
    await confirmChatDecision(ctx(bob), r.data.id);
    const g = await ok(c, 'get_control', { project: key, catalog: cat, control: 'A.2' });
    expect(g.data.project).toMatchObject({
      status: 'deviation',
      applicability: { deviation: { state: 'approved', approvedBy: ['Bob'] } },
    });
    await c.close();
  });

  it('REQ-2.15: delegation – a deviation approval is applied at once under a mandate (deviationApproval respected)', async () => {
    const cur = await getControl(ctx(bob), cat, 'ORG.1', { project: key });
    await setApplicability(
      ctx(bob),
      key,
      cat,
      'ORG.1',
      {
        status: 'deviation',
        scope: 'project',
        justification: 'Migration to the forge in progress.',
        deviation: { owner: carl.userId, deadline: inDays(30) },
      },
      cur.project!.applicability!.version,
    );
    const p = await getProject(ctx(alice), key);
    await updateProject(
      ctx(alice),
      key,
      { approvalMode: 'solo', chatDecisions: 'delegation' },
      p.version,
    );
    const c = await connect(dev.token);
    const args = {
      project: key,
      humanUserId: bob.userId,
      action: 'deviation.approve',
      target: { catalog: cat, control: 'ORG.1' },
      quote: 'Abweichung ORG.1 genehmigt.',
    };
    const setApproval = async (deviationApproval: 'maintainer' | 'compliance_manager') =>
      updateProject(
        ctx(alice),
        key,
        { deviationApproval },
        (await getProject(ctx(alice), key)).version,
      );
    try {
      const noMandate = await fails(c, 'record_human_decision', args, 'FORBIDDEN');
      expect(noMandate.hint).toMatch(/mandate/);
      await grantMandate(ctx(bob), key, {
        agentId: dev.id,
        actions: ['deviation.approve'],
        expiresInDays: 1,
      });
      // deviationApproval compliance_manager: Bob (maintainer) does not qualify.
      await setApproval('compliance_manager');
      await fails(c, 'record_human_decision', args, 'FORBIDDEN');
      await setApproval('maintainer');
      const r = await ok(c, 'record_human_decision', args);
      expect(r.texts[0]).toMatch(/^Applied: deviation\.approve/);
      expect(r.data).toMatchObject({ status: 'applied', mode: 'delegation' });
      expect((await getControl(ctx(bob), cat, 'ORG.1', { project: key })).project).toMatchObject({
        status: 'deviation',
        applicability: { deviation: { state: 'approved', approvedBy: ['Bob'] } },
      });
    } finally {
      const p3 = await getProject(ctx(alice), key);
      await updateProject(
        ctx(alice),
        key,
        { approvalMode: 'team', chatDecisions: 'confirm', deviationApproval: 'maintainer' },
        p3.version,
      );
      await c.close();
    }
  });

  it('list_catalogs: catalogs readable through the catalog scope, with source, licence and my scope', async () => {
    const c = await connect(dev.token);
    const empty = await ok(c, 'list_catalogs');
    expect(empty.data).toEqual([]);
    expect(empty.texts[0]).toMatch(/compliance manager grants catalog scopes.*list_controls/);
    await setAgentCatalogScope(ctx(cm), dev.id, cat, 'read');
    const l = await ok(c, 'list_catalogs');
    expect(l.data).toEqual([
      {
        key: cat,
        title: 'Project controls',
        description: expect.any(String),
        kind: 'internal',
        source: expect.objectContaining({ publisher: 'Security team', licence: 'internal' }),
        latestApproved: 1,
        openDrafts: 0,
        myScope: 'read',
      },
    ]);
    expect((await ok(c, 'list_catalogs', { kind: 'external' })).data).toEqual([]);
    // With the scope, the catalog outline is readable too.
    expect((await ok(c, 'list_controls', { catalog: cat })).data.total).toBe(4);
    await c.close();
  });
});

describe('working agreement and default reviewers (REQ-1.32)', () => {
  const wa = `W${randomBytes(4).toString('hex').toUpperCase()}`;
  let token: string;

  beforeAll(async () => {
    await createProject(ctx(alice), { key: wa, name: 'Agreement' });
    await setMember(ctx(alice), wa, bob.userId, 'maintainer');
    await setMember(ctx(alice), wa, carl.userId, 'contributor');
    await createSpec(ctx(carl), wa, {
      title: 'Agreement spec',
      content: { requirements: [{ priority: 'must', text: 'Do it right' }] },
    });
    await submitRevision(ctx(carl), wa, 'SPEC-1', 1, 1);
    await approveRevision(ctx(bob), wa, 'SPEC-1', 1, 2);
    await createPlan(ctx(carl), wa, { spec: 'SPEC-1', title: 'Plan' });
    await createTask(ctx(carl), wa, 'PLAN-1', { title: 'Do it', requirements: ['REQ-1.1'] });
    const a = await createAgent(ctx(alice), { name: 'wa-bot', project: wa, scope: 'propose' });
    token = (await createAgentToken(ctx(alice), a.id, { name: 't', expiresInDays: 30 })).token;
  });

  it('AC-1.32.1: instructions point to get_working_agreement; the tool falls back to the default', async () => {
    const c = await connect(token);
    expect(c.getInstructions()).toMatch(/get_working_agreement/);
    const tool = (await c.listTools()).tools.find((t) => t.name === 'get_working_agreement')!;
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(tool.description).toMatch(/ask_question/);

    const ws = await ok(c, 'get_working_agreement');
    expect(ws.texts[0]).toMatch(/^Workspace default working agreement, version \d+/);
    expect(ws.texts[1]).toContain('propose_spec_change');
    expect(ws.data).toMatchObject({ project: null, source: 'workspace' });

    const fallback = await ok(c, 'get_working_agreement', { project: wa });
    expect(fallback.data).toMatchObject({ project: wa, source: 'workspace' });
    expect(fallback.texts[0]).toContain(`project ${wa} has no own agreement`);

    await saveWorkingAgreement(
      ctx(bob),
      wa,
      { text: '- Ship small slices\n- Name reviewers\n' },
      0,
    );
    const own = await ok(c, 'get_working_agreement', { project: wa });
    expect(own.data).toMatchObject({ project: wa, source: 'project', version: 1 });
    expect(own.texts[1]).toBe('- Ship small slices\n- Name reviewers\n');

    for (const target of [{ task: 'TASK-1' }, { spec: 'SPEC-1' }]) {
      const b = await ok(c, 'get_context_bundle', { project: wa, ...target });
      const md = b.texts.join('\n');
      expect(md).toContain('## Working agreement');
      expect(md).toContain('- Ship small slices\n- Name reviewers');
      expect(md.indexOf('## Working agreement')).toBeLessThan(
        md.indexOf('task' in target ? '## Task' : '## Requirements'),
      );
    }
    await fails(c, 'get_working_agreement', { project: 'NOPE' }, 'NOT_FOUND');
    await c.close();
  });

  it('AC-1.32.2: request_review without reviewers requests the default reviewers', async () => {
    const p = await getProject(ctx(alice), wa);
    await updateProject(ctx(alice), wa, { defaultReviewers: [bob.userId] }, p.version);
    const c = await connect(token);
    const tool = (await c.listTools()).tools.find((t) => t.name === 'request_review')!;
    expect(tool.description).toMatch(/default reviewers/);
    const change = await ok(c, 'propose_spec_change', {
      project: wa,
      spec: 'SPEC-1',
      edits: [{ op: 'set_section', section: 'goals', text: 'Clear rules.' }],
    });
    const n = change.data.revision.number as number;
    const rr = await ok(c, 'request_review', { project: wa, spec: 'SPEC-1', revision: n });
    expect(rr.texts[0]).toMatch(/in review.*Requested reviewers: Bob\./);
    const review = await getReview(ctx(alice), wa, 'SPEC-1', n);
    expect(review?.reviewers.map((r) => r.userId)).toEqual([bob.userId]);
    await c.close();
  });

  it('AC-1.32.3: agents have no tool to change the agreement', async () => {
    const c = await connect(token);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names.filter((n) => /agreement/.test(n))).toEqual(['get_working_agreement']);
    await c.close();
  });
});
