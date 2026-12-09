import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHttpServer } from '@spechub/mcp';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestAgent,
  db,
  devLogin,
  expectProblem,
  makeApp,
  projectKey,
  type Session,
  type TestAgent,
} from './helpers.ts';

/**
 * Acceptance flow of the brief ("Tests und Abnahme", steps 1–9; REQ-1.27) against the real app
 * and the real MCP server (in-process HTTP listeners) with real Postgres: humans via REST
 * (dev-login sessions), the agent via the MCP SDK client with a `propose` token. The steps
 * build on each other and run in order.
 */

let app: FastifyInstance;
let restBase: string;
const mcpServer = createMcpHttpServer({ db, log: () => {} });
let mcpBase: string;
let alice: Session; // author, project admin
let bob: Session; // second human, maintainer (reviewer)
let bot: TestAgent; // agent with scope `propose`
let mcp: Client;
const key = projectKey();
const P = `/api/v1/projects/${key}`;
const S = `${P}/specs/SPEC-1`;
const R = (n: number) => `${S}/revisions/${n}`;

beforeAll(async () => {
  ({ app } = await makeApp());
  await app.listen({ port: 0, host: '127.0.0.1' });
  restBase = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  await new Promise<void>((r) => mcpServer.listen(0, '127.0.0.1', r));
  mcpBase = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}`;
  alice = await devLogin(app, 'Alice');
  bob = await devLogin(app, 'Bob');
});

afterAll(async () => {
  await mcp?.close();
  await mcpServer.closeMcp();
  await new Promise((r) => mcpServer.close(r));
  await app.close();
});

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

/** A REST call by the agent over real HTTP with its bearer token. */
async function agentRest(method: string, path: string, ifMatch?: number) {
  const res = await fetch(`${restBase}${path}`, {
    method,
    headers: {
      ...bot.headers,
      accept: 'application/json',
      'content-type': 'application/json',
      ...(ifMatch !== undefined && { 'if-match': `"${ifMatch}"` }),
    },
    body: '{}',
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Current version of a spec revision (the If-Match value of revision writes). */
const version = async (who: Session, url: string): Promise<number> =>
  (await call(app, who, 'GET', url)).json().revision.version;

describe('acceptance flow (brief steps 1–9)', () => {
  it('1. a human creates a project and a spec with three requirements and criteria and submits it for review', async () => {
    expect(
      (await call(app, alice, 'POST', '/api/v1/projects', { body: { key, name: 'Shop' } }))
        .statusCode,
    ).toBe(201);
    expect(
      (await call(app, alice, 'PUT', `${P}/members/${bob.id}`, { body: { role: 'maintainer' } }))
        .statusCode,
    ).toBe(204);
    const spec = await call(app, alice, 'POST', `${P}/specs`, {
      body: {
        title: 'Checkout',
        content: {
          context: 'Checkout is slow.',
          nonGoals: 'No crypto payments.',
          constraints: 'PCI DSS applies.',
          requirements: [
            {
              priority: 'must',
              text: 'Customers pay by card.',
              criteria: [{ text: 'Given a valid card, the order is paid once.' }],
            },
            {
              priority: 'should',
              text: 'Customers pay by invoice.',
              criteria: [{ text: 'Given an invoice order, an invoice is sent.' }],
            },
            {
              priority: 'could',
              text: 'Customers save their card.',
              criteria: [{ text: 'Given consent, the card is stored tokenized.' }],
            },
          ],
        },
      },
    });
    expect(spec.statusCode).toBe(201);
    expect(spec.json().content.requirements.map((r: { key: string }) => r.key)).toEqual([
      'REQ-1.1',
      'REQ-1.2',
      'REQ-1.3',
    ]);
    const submitted = await call(app, alice, 'POST', `${R(1)}/submit`, { ifMatch: 1 });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().revision.status).toBe('in_review');
    const review = await call(app, alice, 'POST', `${R(1)}/review`, {
      body: { reviewers: [bob.id] },
    });
    expect(review.statusCode).toBe(200);
  });

  it('2. a second human comments, the comment is resolved, the spec is approved; the author cannot approve', async () => {
    const c = await call(app, bob, 'POST', `${R(1)}/comments`, {
      body: { anchor: { kind: 'requirement', key: 'REQ-1.2' }, body: 'Which invoice provider?' },
    });
    expect(c.statusCode).toBe(201);
    expectProblem(
      await call(app, bob, 'POST', `${R(1)}/approve`, { ifMatch: 2 }),
      409,
      'APPROVAL_BLOCKED',
    );
    const resolved = await call(
      app,
      alice,
      'POST',
      `${P}/comment-threads/${c.json().threadId}/resolve`,
      {
        body: { resolved: true },
      },
    );
    expect(resolved.json()).toMatchObject({ resolved: true });
    expectProblem(
      await call(app, alice, 'POST', `${R(1)}/approve`, { ifMatch: 2 }),
      403,
      'FORBIDDEN',
    );
    const ok = await call(app, bob, 'POST', `${R(1)}/approve`, { ifMatch: 2 });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().revision).toMatchObject({ status: 'approved', approvedBy: ['Bob'] });
  });

  it('3. a plan with tasks is created; coverage shows an uncovered requirement', async () => {
    expect(
      (
        await call(app, alice, 'POST', `${P}/plans`, {
          body: { spec: 'SPEC-1', title: 'Build checkout' },
        })
      ).statusCode,
    ).toBe(201);
    for (const [title, req, ac] of [
      ['Card payment', 'REQ-1.1', 'AC-1.1.1'],
      ['Invoice payment', 'REQ-1.2', 'AC-1.2.1'],
    ]) {
      const t = await call(app, alice, 'POST', `${P}/plans/PLAN-1/tasks`, {
        body: { title, description: `Implement ${req}.`, requirements: [req], criteria: [ac] },
      });
      expect(t.statusCode).toBe(201);
    }
    const cov = (await call(app, alice, 'GET', `${S}/coverage`)).json();
    expect(cov.requirements.map((r: { key: string; status: string }) => [r.key, r.status])).toEqual(
      [
        ['REQ-1.1', 'covered'],
        ['REQ-1.2', 'covered'],
        ['REQ-1.3', 'uncovered'],
      ],
    );
    expect(cov.summary.requirements.uncovered).toBe(1);
  });

  it('4. an agent connects via MCP with a propose token and works on a task', async () => {
    bot = await createTestAgent(app, alice, key, 'propose', 'claude');
    mcp = new Client({ name: 'acceptance-agent', version: '1.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(`${mcpBase}/mcp`), {
        requestInit: { headers: bot.headers },
      }),
    );
    const bundle = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(bundle.data).toContain('# Context bundle – TASK-1');
    expect(bundle.data).toContain('Customers pay by card.');
    expect(bundle.data).toContain('Given a valid card, the order is paid once.');
    expect(bundle.data).not.toContain('STALE');
    const claimed = await tool('claim_task', { project: key, task: 'TASK-1' });
    expect(claimed.data).toMatchObject({
      status: 'in_progress',
      assignee: { kind: 'agent', id: bot.id, label: 'claude' },
    });
    const adr = await tool('propose_decision', {
      project: key,
      title: 'Use PSP Acme for card payments',
      context: 'We need a PSP.',
      decision: 'We integrate PSP Acme.',
      consequences: 'Contract with Acme required.',
      scope: 'spec',
      specs: ['SPEC-1'],
      requirements: ['REQ-1.1'],
      originTask: 'TASK-1',
    });
    expect(adr.data).toMatchObject({
      key: 'ADR-1',
      status: 'proposed',
      origin: { kind: 'agent', task: 'TASK-1' },
    });
    const q = await tool('ask_question', {
      project: key,
      task: 'TASK-1',
      text: 'Should failed payments be retried?',
    });
    expect(q.data).toMatchObject({ status: 'open', askedByKind: 'agent', task: 'TASK-1' });
    await tool('add_task_evidence', {
      project: key,
      task: 'TASK-1',
      type: 'pr',
      url: 'https://git.example.test/shop/pulls/7',
      label: 'PR 7',
    });
    const done = await tool('update_task', {
      project: key,
      task: 'TASK-1',
      status: 'in_review',
      notes: 'Implemented with PSP Acme (ADR-1 proposed).',
    });
    expect(done.data).toMatchObject({ status: 'in_review', evidence: [{ type: 'pr' }] });
  });

  it('5. approve/accept by the agent is rejected via MCP and REST with a hint naming the right way', async () => {
    // MCP: there is no approve/accept tool; calling one fails. The right way is request_review.
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).filter((n) => /approve|accept/.test(n))).toEqual([]);
    const viaMcp = await mcp
      .callTool({ name: 'approve_spec', arguments: { project: key, spec: 'SPEC-1' } })
      .then((r) => (r as ToolResult).isError === true)
      .catch(() => true);
    expect(viaMcp).toBe(true);

    // The agent proposes a change (REQ-1.1 changed) and requests a review: the right way.
    const draft = await tool('propose_spec_change', {
      project: key,
      spec: 'SPEC-1',
      edits: [
        { op: 'update_requirement', key: 'REQ-1.1', text: 'Customers pay by card or wallet.' },
      ],
    });
    expect(draft.data.revision).toMatchObject({ number: 2, status: 'draft', basedOn: 1 });
    const rr = await tool('request_review', {
      project: key,
      spec: 'SPEC-1',
      revision: 2,
      reviewers: [bob.id],
    });
    expect(rr.data.revision).toMatchObject({ number: 2, status: 'in_review' });

    // REST with the agent's bearer token: approve and accept are human-only.
    const rev2 = await version(bob, R(2));
    const approve = await agentRest('POST', `${R(2)}/approve`, rev2);
    expect(approve.status).toBe(403);
    expect(approve.body).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED' });
    expect(approve.body.hint).toMatch(/review/i);
    const accept = await agentRest('POST', `${P}/decisions/ADR-1/accept`, 1);
    expect(accept.status).toBe(403);
    expect(accept.body).toMatchObject({ code: 'HUMAN_APPROVAL_REQUIRED' });
    expect(accept.body.hint).toMatch(/human/i);
    expect((await call(app, bob, 'GET', `${P}/decisions/ADR-1`)).json().status).toBe('proposed');
    expect((await call(app, bob, 'GET', R(2))).json().revision.status).toBe('in_review');
  });

  it('6. a human accepts the decision; it then appears in the context bundle', async () => {
    const before = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(before.data).not.toContain('Use PSP Acme');
    const d = (await call(app, bob, 'GET', `${P}/decisions/ADR-1`)).json();
    const acc = await call(app, bob, 'POST', `${P}/decisions/ADR-1/accept`, { ifMatch: d.version });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ status: 'accepted', decider: 'Bob' });
    const after = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(after.data).toContain('ADR-1');
    expect(after.data).toContain('Use PSP Acme for card payments');
    expect(after.data).toContain('We integrate PSP Acme.');
  });

  it('7. a new revision changing a requirement is approved: task stale, diff shows it, get_spec returns it', async () => {
    const ok = await call(app, bob, 'POST', `${R(2)}/approve`, {
      ifMatch: await version(bob, R(2)),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().revision).toMatchObject({ number: 2, status: 'approved' });

    const t1 = (await call(app, alice, 'GET', `${P}/tasks/TASK-1`)).json();
    expect(t1).toMatchObject({
      stale: true,
      staleChanges: [
        {
          key: 'REQ-1.1',
          change: 'changed',
          before: { text: 'Customers pay by card.' },
          after: { text: 'Customers pay by card or wallet.' },
        },
      ],
    });
    expect((await call(app, alice, 'GET', `${P}/tasks/TASK-2`)).json().stale).toBe(false);

    const diff = (await call(app, alice, 'GET', `${S}/diff?from=1&to=2`)).json();
    const changed = diff.requirements.filter((r: { change: string }) => r.change !== 'unchanged');
    expect(changed).toEqual([
      expect.objectContaining({
        key: 'REQ-1.1',
        change: 'changed',
        before: expect.objectContaining({ text: 'Customers pay by card.' }),
        after: expect.objectContaining({ text: 'Customers pay by card or wallet.' }),
      }),
    ]);

    const spec = await tool('get_spec', { project: key, spec: 'SPEC-1' });
    expect(spec.data).toMatchObject({
      approved: true,
      spec: { revision: { number: 2, status: 'approved' } },
    });
    expect(spec.data.spec.content.requirements[0]).toMatchObject({
      key: 'REQ-1.1',
      text: 'Customers pay by card or wallet.',
    });
    const bundle = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(bundle.data).toContain('STALE');
    expect(bundle.data).toContain('REQ-1.1');
  });

  it('8. the audit log shows every step attributed to human or agent (incl. token id)', async () => {
    const res = await call(app, alice, 'GET', `${P}/audit?limit=200`);
    expect(res.statusCode).toBe(200);
    type Entry = {
      action: string;
      objectId: string;
      actor: { kind: string; id: string | null; label: string; tokenId: string | null };
    };
    const items = (res.json().items as Entry[]).slice().reverse();
    const by = (action: string, objectId?: string) =>
      items.filter((e) => e.action === action && (!objectId || e.objectId.endsWith(objectId)));
    const human = (s: Session) => ({
      kind: 'human',
      id: s.id,
      label: s.displayName,
      tokenId: null,
    });
    const agent = { kind: 'agent', id: bot.id, label: 'claude', tokenId: bot.tokenId };

    const expected: [string, string | undefined, object][] = [
      ['project.created', undefined, human(alice)],
      ['project.member_set', undefined, human(alice)],
      ['spec.created', 'SPEC-1', human(alice)],
      ['spec.revision_submitted', 'SPEC-1/1', human(alice)],
      ['review.requested', 'SPEC-1/1', human(alice)],
      ['comment.created', undefined, human(bob)],
      ['comment.thread_resolved', undefined, human(alice)],
      ['spec.revision_approved', 'SPEC-1/1', human(bob)],
      ['plan.created', undefined, human(alice)],
      ['task.created', 'TASK-1', human(alice)],
      ['task.created', 'TASK-2', human(alice)],
      ['agent.created', undefined, human(alice)],
      ['task.claimed', 'TASK-1', agent],
      ['decision.proposed', 'ADR-1', agent],
      ['question.asked', undefined, agent],
      ['task.evidence_added', 'TASK-1', agent],
      ['task.status_changed', 'TASK-1', agent],
      ['spec.draft_created', 'SPEC-1/2', agent],
      ['spec.revision_submitted', 'SPEC-1/2', agent],
      ['decision.accepted', 'ADR-1', human(bob)],
      ['spec.revision_approved', 'SPEC-1/2', human(bob)],
    ];
    for (const [action, objectId, actor] of expected) {
      const found = by(action, objectId);
      expect(found.length, `${action} ${objectId ?? ''}`).toBeGreaterThan(0);
      expect(found[0]!.actor, `${action} ${objectId ?? ''}`).toEqual(actor);
    }
    // The token itself is a workspace-level object: its creation is audited without project.
    const tokenAudit = await db
      .selectFrom('audit_log')
      .select(['actor_kind', 'actor_user_id', 'actor_token_id'])
      .where('action', '=', 'agent.token_created')
      .where('object_id', '=', `${bot.id}/${bot.tokenId}`)
      .execute();
    expect(tokenAudit).toEqual([
      { actor_kind: 'human', actor_user_id: alice.id, actor_token_id: null },
    ]);
    // Order of the core steps follows the flow.
    const pos = (action: string, objectId?: string) => items.indexOf(by(action, objectId)[0]!);
    expect(pos('spec.revision_approved', 'SPEC-1/1')).toBeLessThan(pos('task.claimed', 'TASK-1'));
    expect(pos('task.claimed', 'TASK-1')).toBeLessThan(pos('decision.accepted', 'ADR-1'));
    expect(pos('decision.accepted', 'ADR-1')).toBeLessThan(
      pos('spec.revision_approved', 'SPEC-1/2'),
    );
    // Rejected attempts wrote nothing; every agent entry carries the token id.
    for (const e of items.filter((x) => x.actor.kind === 'agent')) {
      expect(e.actor).toEqual(agent);
      expect(e.action).not.toMatch(/approved|accepted/);
    }
  });

  it('9. spec and decision exported as Markdown, imported into an empty project, identical', async () => {
    const specMd = await call(app, alice, 'GET', `${S}/export`);
    expect(specMd.statusCode).toBe(200);
    expect(specMd.body).toContain('id: SPEC-1');
    expect(specMd.body).toContain('Customers pay by card or wallet.');
    const adrMd = await call(app, alice, 'GET', `${P}/decisions/ADR-1/export`);
    expect(adrMd.statusCode).toBe(200);
    expect(adrMd.body).toContain('id: ADR-1');

    const other = projectKey();
    await call(app, alice, 'POST', '/api/v1/projects', { body: { key: other, name: 'Copy' } });
    const O = `/api/v1/projects/${other}`;
    expect((await call(app, alice, 'GET', `${O}/specs`)).json().items).toEqual([]);
    const is = await call(app, alice, 'POST', `${O}/specs/import`, { text: specMd.body });
    expect(is.statusCode).toBe(201);
    expect(is.json()).toMatchObject({ key: 'SPEC-1', revision: { number: 2, status: 'approved' } });
    const id = await call(app, alice, 'POST', `${O}/decisions/import`, { text: adrMd.body });
    expect(id.statusCode).toBe(201);
    expect(id.json()).toMatchObject({ key: 'ADR-1', status: 'accepted' });

    expect((await call(app, alice, 'GET', `${O}/specs/SPEC-1/export`)).body).toBe(specMd.body);
    expect((await call(app, alice, 'GET', `${O}/decisions/ADR-1/export`)).body).toBe(adrMd.body);
  });
});
