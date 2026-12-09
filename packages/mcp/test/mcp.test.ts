import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  approveRevision,
  confirmChatDecision,
  createAgent,
  createAgentToken,
  createDb,
  createPlan,
  createProject,
  createSpec,
  createTask,
  getProject,
  getSpec,
  grantMandate,
  listChatDecisions,
  setMember,
  submitRevision,
  updateProject,
  upsertOidcUser,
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

async function human(name: string): Promise<HumanActor> {
  const row = await upsertOidcUser(db, {
    issuer: 'https://issuer.test',
    subject: `${name}-${uid()}`,
    email: `${name.toLowerCase()}-${uid()}@example.test`,
    displayName: name,
  });
  return { kind: 'human', userId: row.id, displayName: name, isWorkspaceAdmin: false };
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
  return { id: a.id, token: t.token };
}

beforeAll(async () => {
  [alice, bob, carl] = (await Promise.all(['Alice', 'Bob', 'Carl'].map(human))) as [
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
