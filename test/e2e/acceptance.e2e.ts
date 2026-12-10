import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Acceptance flow of the brief ("Tests und Abnahme", steps 1–9; REQ-1.27) against a FRESH
 * installation started with `docker compose up` (scripts/e2e-compose.sh). Same steps and checks
 * as the in-process test packages/server/test/acceptance.test.ts, but over real HTTP only:
 * humans via REST with local-account sessions (cookie + CSRF header, ADR-25), the agent via the
 * official MCP client against the MCP container with a `propose` token created through REST.
 *
 * APP_URL (default http://localhost:3000), MCP_URL (default http://localhost:3001; `/mcp` is
 * appended when the URL has no path). The first admin (E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD) is
 * created with the one-time setup token from the app log (E2E_SETUP_TOKEN); it invites the
 * other humans, who set their passwords via the invitation links.
 */

const APP_URL = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const mcpUrl = new URL(process.env.MCP_URL ?? 'http://localhost:3001');
if (mcpUrl.pathname === '/' || mcpUrl.pathname === '') mcpUrl.pathname = '/mcp';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'admin@e2e.example.test';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'e2e-admin-passphrase';
const SETUP_TOKEN = process.env.E2E_SETUP_TOKEN ?? '';

const uid = () => randomBytes(4).toString('hex');
const projectKey = () => `E${randomBytes(5).toString('hex').toUpperCase()}`;

type Session = { cookie: string; id: string; email: string; displayName: string };
type Agent = { id: string; tokenId: string; headers: { authorization: string } };
type Res = {
  status: number;
  type: string;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: () => any;
};

async function http(
  method: string,
  path: string,
  o: {
    who?: Session | Agent | null;
    body?: unknown;
    text?: string;
    ifMatch?: number;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (o.who && 'cookie' in o.who) headers.cookie = o.who.cookie;
  if (o.who && 'headers' in o.who) Object.assign(headers, o.who.headers);
  if (method !== 'GET') headers['x-requested-with'] = 'spechub';
  if (o.ifMatch !== undefined) headers['if-match'] = `"${o.ifMatch}"`;
  let body: string | undefined;
  if (o.text !== undefined) {
    headers['content-type'] = 'text/markdown; charset=utf-8';
    body = o.text;
  } else if (method !== 'GET' && method !== 'DELETE') {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(o.body ?? {});
  }
  const res = await fetch(`${APP_URL}${path}`, { method, headers, body });
  const text = await res.text();
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? '',
    text,
    json: () => JSON.parse(text),
  };
}

const call = (
  who: Session | Agent | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  o: { body?: unknown; text?: string; ifMatch?: number } = {},
) => http(method, path, { ...o, who });

function expectProblem(res: Res, status: number, code: string) {
  if (res.status !== status)
    throw new Error(`expected ${status} ${code}, got ${res.status} ${res.text}`);
  expect(res.type).toMatch(/^application\/problem\+json/);
  const body = res.json();
  expect(body.code).toBe(code);
  for (const k of ['type', 'title', 'status', 'detail', 'code']) expect(body).toHaveProperty(k);
  return body as { code: string; hint?: string; detail: string };
}

async function authPost(path: string, body: unknown) {
  const res = await fetch(`${APP_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'spechub' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`${path} failed: ${res.status} ${text}`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith('spechub_session='));
  if (!cookie) throw new Error('no session cookie');
  const me = JSON.parse(text) as { id: string; email: string; displayName: string };
  return { cookie, id: me.id, email: me.email, displayName: me.displayName } satisfies Session;
}

/** The first workspace admin: one-time setup token on a fresh stack, else password sign-in. */
async function adminLogin(): Promise<Session> {
  try {
    return await authPost('/auth/local/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  } catch (err) {
    if (!SETUP_TOKEN) throw err;
    return authPost('/auth/setup', {
      token: SETUP_TOKEN,
      email: ADMIN_EMAIL,
      displayName: 'E2E Admin',
      password: ADMIN_PASSWORD,
    });
  }
}

/** Invites a human (as admin) and accepts the invitation: a local account with a session. */
async function invitedLogin(admin: Session, name: string): Promise<Session> {
  const email = `${name.toLowerCase()}-${uid()}@e2e.example.test`;
  const inv = await call(admin, 'POST', '/api/v1/admin/users', {
    body: { email, displayName: name },
  });
  if (inv.status !== 201) throw new Error(`invite failed: ${inv.status} ${inv.text}`);
  const token = new URL(inv.json().link.url as string).searchParams.get('token')!;
  return authPost('/auth/password/set', { token, password: `${name}-${uid()}-passphrase` });
}

/** Creates an agent with a project scope and a 30-day token via REST (as project admin). */
async function createAgent(admin: Session, key: string, scope: 'read' | 'propose', name: string) {
  const a = await call(admin, 'POST', '/api/v1/agents', { body: { name, project: key, scope } });
  if (a.status !== 201) throw new Error(`agent create failed: ${a.status} ${a.text}`);
  const id = a.json().id as string;
  const t = await call(admin, 'POST', `/api/v1/agents/${id}/tokens`, {
    body: { name: 'e2e', expiresInDays: 30 },
  });
  if (t.status !== 201) throw new Error(`token create failed: ${t.status} ${t.text}`);
  return {
    id,
    tokenId: t.json().id as string,
    headers: { authorization: `Bearer ${t.json().token as string}` },
  } satisfies Agent;
}

let admin: Session; // first workspace admin (setup link)
let alice: Session; // author, project admin
let bob: Session; // second human, maintainer (reviewer)
let bot: Agent; // agent with scope `propose`
let mcp: Client;
const key = projectKey();
const P = `/api/v1/projects/${key}`;
const S = `${P}/specs/SPEC-1`;
const R = (n: number) => `${S}/revisions/${n}`;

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

const version = async (who: Session, url: string): Promise<number> =>
  (await call(who, 'GET', url)).json().revision.version;

beforeAll(async () => {
  const health = await fetch(`${APP_URL}/health`);
  expect(health.status).toBe(200);
  const mcpHealth = await fetch(new URL('/health', mcpUrl));
  expect(mcpHealth.status).toBe(200);
  admin = await adminLogin();
  expect((await call(admin, 'GET', '/auth/me')).json()).toMatchObject({
    isWorkspaceAdmin: true,
    method: 'local',
  });
  alice = await invitedLogin(admin, 'Alice');
  bob = await invitedLogin(admin, 'Bob');
});

afterAll(async () => {
  await mcp?.close();
});

describe('fresh installation: sample data (brief, Arbeitsweise step 5)', () => {
  const docs = new URL('../../docs/', import.meta.url);
  const files = (sub: string) =>
    readdirSync(new URL(sub, docs))
      .filter((f) => f.endsWith('.md'))
      .map((f) => ({
        key: /^((?:SPEC|ADR)-\d+)/.exec(f)![1]!,
        text: readFileSync(new URL(`${sub}${f}`, docs), 'utf8'),
      }));

  it('docs/specs and docs/decisions are seeded into SPECHUB and export byte-identically', async () => {
    const specs = files('specs/');
    const adrs = files('decisions/');
    const SP = '/api/v1/projects/SPECHUB';
    const listed = (await call(admin, 'GET', `${SP}/specs`)).json().items as { key: string }[];
    expect(listed.map((s) => s.key).sort()).toEqual(specs.map((s) => s.key).sort());
    // Each docs file is revision 1 of its spec. The sample demo approves SPEC-1 revision 1
    // (later superseded), which changes only status and approval lines of the front matter.
    const approvalLines = /^(status|approved_at|approved_by): .*$/gm;
    for (const f of specs) {
      const out = await call(admin, 'GET', `${SP}/specs/${f.key}/export?revision=1`);
      expect(out.status, f.key).toBe(200);
      if (f.key !== 'SPEC-1') {
        expect(out.text, f.key).toBe(f.text);
        continue;
      }
      expect(out.text.match(approvalLines), f.key).toEqual([
        'status: Superseded',
        expect.stringMatching(/^approved_at: \S+/),
        'approved_by: [Sample Maintainer]',
      ]);
      const docLines = f.text.match(approvalLines)!;
      let i = 0;
      expect(
        out.text.replace(approvalLines, () => docLines[i++]!),
        f.key,
      ).toBe(f.text);
    }
    // The demo adds ADRs after the imported ones (proposed or rejected, never accepted).
    const decisions = await call(admin, 'GET', `${SP}/decisions`);
    const items = decisions.json().items as { key: string; status: string }[];
    const docKeys = new Set(adrs.map((d) => d.key));
    expect(
      items
        .filter((d) => docKeys.has(d.key))
        .map((d) => d.key)
        .sort(),
    ).toEqual([...docKeys].sort());
    expect(items.filter((d) => !docKeys.has(d.key)).every((d) => d.status !== 'accepted')).toBe(
      true,
    );
    for (const f of adrs) {
      const out = await call(admin, 'GET', `${SP}/decisions/${f.key}/export`);
      expect(out.status, f.key).toBe(200);
      expect(out.text, f.key).toBe(f.text);
    }
    console.log(`sample data: ${specs.length} specs, ${adrs.length} decisions byte-identical`);
  });
});

describe('local accounts and API keys (ADR-25)', () => {
  it('the setup link is used up, the dev login is off and a personal API key acts as its human', async () => {
    const config = (await call(null, 'GET', '/auth/config')).json();
    expect(config).toMatchObject({ local: true, devLogin: false, setupRequired: false });
    if (SETUP_TOKEN) {
      expectProblem(
        await call(null, 'POST', '/auth/link-info', { body: { token: SETUP_TOKEN } }),
        404,
        'NOT_FOUND',
      );
    }
    const created = await call(alice, 'POST', '/api/v1/me/api-keys', {
      body: { name: 'e2e', expiresInDays: 1 },
    });
    expect(created.status).toBe(201);
    const auth = { authorization: `Bearer ${created.json().key as string}` };
    const me = await fetch(`${APP_URL}/api/v1/me`, { headers: auth });
    expect((await me.json()) as { id: string; kind: string }).toMatchObject({
      kind: 'human',
      id: alice.id,
    });
    await call(alice, 'POST', `/api/v1/me/api-keys/${created.json().id as string}/revoke`);
    expect((await fetch(`${APP_URL}/api/v1/me`, { headers: auth })).status).toBe(401);
  });
});

describe('acceptance flow on a fresh docker compose installation (brief steps 1–9)', () => {
  it('1. a human creates a project and a spec with three requirements and criteria and submits it for review', async () => {
    expect(
      (await call(alice, 'POST', '/api/v1/projects', { body: { key, name: 'Shop' } })).status,
    ).toBe(201);
    expect(
      (await call(alice, 'PUT', `${P}/members/${bob.id}`, { body: { role: 'maintainer' } })).status,
    ).toBe(204);
    const spec = await call(alice, 'POST', `${P}/specs`, {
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
    expect(spec.status).toBe(201);
    expect(spec.json().content.requirements.map((r: { key: string }) => r.key)).toEqual([
      'REQ-1.1',
      'REQ-1.2',
      'REQ-1.3',
    ]);
    const submitted = await call(alice, 'POST', `${R(1)}/submit`, { ifMatch: 1 });
    expect(submitted.status).toBe(200);
    expect(submitted.json().revision.status).toBe('in_review');
    const review = await call(alice, 'POST', `${R(1)}/review`, { body: { reviewers: [bob.id] } });
    expect(review.status).toBe(200);
  });

  it('2. a second human comments, the comment is resolved, the spec is approved; the author cannot approve', async () => {
    const c = await call(bob, 'POST', `${R(1)}/comments`, {
      body: { anchor: { kind: 'requirement', key: 'REQ-1.2' }, body: 'Which invoice provider?' },
    });
    expect(c.status).toBe(201);
    expectProblem(
      await call(bob, 'POST', `${R(1)}/approve`, { ifMatch: 2 }),
      409,
      'APPROVAL_BLOCKED',
    );
    const resolved = await call(
      alice,
      'POST',
      `${P}/comment-threads/${c.json().threadId}/resolve`,
      {
        body: { resolved: true },
      },
    );
    expect(resolved.json()).toMatchObject({ resolved: true });
    expectProblem(await call(alice, 'POST', `${R(1)}/approve`, { ifMatch: 2 }), 403, 'FORBIDDEN');
    const ok = await call(bob, 'POST', `${R(1)}/approve`, { ifMatch: 2 });
    expect(ok.status).toBe(200);
    expect(ok.json().revision).toMatchObject({ status: 'approved', approvedBy: ['Bob'] });
  });

  it('3. a plan with tasks is created; coverage shows an uncovered requirement', async () => {
    expect(
      (
        await call(alice, 'POST', `${P}/plans`, {
          body: { spec: 'SPEC-1', title: 'Build checkout' },
        })
      ).status,
    ).toBe(201);
    for (const [title, req, ac] of [
      ['Card payment', 'REQ-1.1', 'AC-1.1.1'],
      ['Invoice payment', 'REQ-1.2', 'AC-1.2.1'],
    ]) {
      const t = await call(alice, 'POST', `${P}/plans/PLAN-1/tasks`, {
        body: { title, description: `Implement ${req}.`, requirements: [req], criteria: [ac] },
      });
      expect(t.status).toBe(201);
    }
    const cov = (await call(alice, 'GET', `${S}/coverage`)).json();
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
    bot = await createAgent(alice, key, 'propose', 'claude');
    mcp = new Client({ name: 'e2e-acceptance-agent', version: '1.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers: bot.headers } }),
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
    expect(tools.map((t) => t.name)).toContain('request_review');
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
    const approve = expectProblem(
      await call(bot, 'POST', `${R(2)}/approve`, { ifMatch: await version(bob, R(2)) }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    expect(approve.hint).toMatch(/review/i);
    const accept = expectProblem(
      await call(bot, 'POST', `${P}/decisions/ADR-1/accept`, { ifMatch: 1 }),
      403,
      'HUMAN_APPROVAL_REQUIRED',
    );
    expect(accept.hint).toMatch(/human/i);
    expect((await call(bob, 'GET', `${P}/decisions/ADR-1`)).json().status).toBe('proposed');
    expect((await call(bob, 'GET', R(2))).json().revision.status).toBe('in_review');
  });

  it('6. a human accepts the decision; it then appears in the context bundle', async () => {
    const before = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(before.data).not.toContain('Use PSP Acme');
    const d = (await call(bob, 'GET', `${P}/decisions/ADR-1`)).json();
    const acc = await call(bob, 'POST', `${P}/decisions/ADR-1/accept`, { ifMatch: d.version });
    expect(acc.status).toBe(200);
    expect(acc.json()).toMatchObject({ status: 'accepted', decider: 'Bob' });
    const after = await tool('get_context_bundle', { project: key, task: 'TASK-1' });
    expect(after.data).toContain('ADR-1');
    expect(after.data).toContain('Use PSP Acme for card payments');
    expect(after.data).toContain('We integrate PSP Acme.');
  });

  it('7. a new revision changing a requirement is approved: task stale, diff shows it, get_spec returns it', async () => {
    const ok = await call(bob, 'POST', `${R(2)}/approve`, { ifMatch: await version(bob, R(2)) });
    expect(ok.status).toBe(200);
    expect(ok.json().revision).toMatchObject({ number: 2, status: 'approved' });

    const t1 = (await call(alice, 'GET', `${P}/tasks/TASK-1`)).json();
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
    expect((await call(alice, 'GET', `${P}/tasks/TASK-2`)).json().stale).toBe(false);

    const diff = (await call(alice, 'GET', `${S}/diff?from=1&to=2`)).json();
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
    const res = await call(alice, 'GET', `${P}/audit?limit=200`);
    expect(res.status).toBe(200);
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
    // The CSV export carries the same attribution (token id of the agent entries).
    const csv = await call(alice, 'GET', `${P}/audit/export?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(bot.tokenId);
    // The workspace audit hash chain is intact (checked by the workspace admin).
    const verify = await call(admin, 'GET', '/api/v1/audit/verify');
    expect(verify.status).toBe(200);
    expect(verify.json()).toMatchObject({ ok: true, firstBrokenId: null });
    expect(verify.json().checked).toBeGreaterThan(expected.length);
  });

  it('9. spec and decision exported as Markdown, imported into an empty project, identical', async () => {
    const specMd = await call(alice, 'GET', `${S}/export`);
    expect(specMd.status).toBe(200);
    expect(specMd.text).toContain('id: SPEC-1');
    expect(specMd.text).toContain('Customers pay by card or wallet.');
    const adrMd = await call(alice, 'GET', `${P}/decisions/ADR-1/export`);
    expect(adrMd.status).toBe(200);
    expect(adrMd.text).toContain('id: ADR-1');

    const other = projectKey();
    expect(
      (await call(alice, 'POST', '/api/v1/projects', { body: { key: other, name: 'Copy' } }))
        .status,
    ).toBe(201);
    const O = `/api/v1/projects/${other}`;
    expect((await call(alice, 'GET', `${O}/specs`)).json().items).toEqual([]);
    expect((await call(alice, 'GET', `${O}/decisions`)).json().items).toEqual([]);
    const is = await call(alice, 'POST', `${O}/specs/import`, { text: specMd.text });
    expect(is.status).toBe(201);
    expect(is.json()).toMatchObject({ key: 'SPEC-1', revision: { number: 2, status: 'approved' } });
    const id = await call(alice, 'POST', `${O}/decisions/import`, { text: adrMd.text });
    expect(id.status).toBe(201);
    expect(id.json()).toMatchObject({ key: 'ADR-1', status: 'accepted' });

    expect((await call(alice, 'GET', `${O}/specs/SPEC-1/export`)).text).toBe(specMd.text);
    expect((await call(alice, 'GET', `${O}/decisions/ADR-1/export`)).text).toBe(adrMd.text);
  });
});
