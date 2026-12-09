import { lookup } from 'node:dns/promises';
import { beforeEach, describe, expect, it } from 'vitest';
import { appendAudit } from '../src/audit.ts';
import {
  acceptDecision,
  AdapterRegistry,
  approveRevision,
  createPlan,
  createSpec,
  createTask,
  isBlockedAddress,
  proposeDecision,
  rejectDecision,
  runOutboxOnce,
  submitRevision,
  updateTask,
  webhookUrlProblem,
  type DomainEvent,
  type IntegrationAdapter,
} from '../src/index.ts';
import { guardedLookup, postJson } from '../src/integrations/http.ts';
import { ctx, expectCode, makeTeam, type Team } from './helpers.ts';

/** Outbox, domain events and adapter delivery (REQ-1.24, ADR-12) against real Postgres. */

let t: Team;
beforeEach(async () => {
  t = await makeTeam();
});

const eventsOf = (key: string) =>
  ctxDb()
    .selectFrom('domain_events as e')
    .innerJoin('projects as p', 'p.id', 'e.project_id')
    .select(['e.id', 'e.type', 'e.payload', 'e.created_at'])
    .where('p.key', '=', key)
    .orderBy('e.seq')
    .execute();
const ctxDb = () => ctx(t.admin).db;

async function approvedSpec(): Promise<void> {
  await createSpec(ctx(t.contributor), t.key, {
    title: 'Checkout',
    content: {
      context: 'SECRET-CONTENT-must-not-leak',
      requirements: [{ priority: 'must', text: 'Pay by card', criteria: [{ text: 'Charged' }] }],
    },
  });
  await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
  await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
}

describe('domain events in the outbox', () => {
  it('approve, decisions and task status changes emit events with keys, actor, no content', async () => {
    await approvedSpec();
    const d = await proposeDecision(ctx(t.contributor), t.key, {
      title: 'Use provider A',
      decision: 'A.',
      specs: ['SPEC-1'],
    });
    await acceptDecision(ctx(t.maintainer), t.key, d.key, d.version);
    const d2 = await proposeDecision(ctx(t.contributor), t.key, { title: 'Use B', decision: 'B.' });
    await rejectDecision(ctx(t.maintainer), t.key, d2.key, d2.version, 'no');
    const plan = await createPlan(ctx(t.contributor), t.key, { spec: 'SPEC-1', title: 'Build' });
    const task = await createTask(ctx(t.contributor), t.key, plan.key, {
      title: 'Card form',
      requirements: ['REQ-1.1'],
    });
    const moved = await updateTask(
      ctx(t.contributor),
      t.key,
      task.key,
      { status: 'in_progress' },
      task.version,
    );
    // Notes only: no status change, no event.
    await updateTask(ctx(t.contributor), t.key, task.key, { notes: 'x' }, moved.version);

    const events = await eventsOf(t.key);
    expect(events.map((e) => e.type)).toEqual([
      'spec.revision.submitted',
      'spec.revision.approved',
      'decision.accepted',
      'decision.rejected',
      'task.status_changed',
    ]);
    const approved = events[1]!.payload as Record<string, unknown>;
    expect(approved).toMatchObject({
      project: { key: t.key },
      actor: { kind: 'human', label: t.maintainer.displayName, id: t.maintainer.userId },
      data: { spec: 'SPEC-1', revision: 1, status: 'approved', supersededRevision: null },
    });
    expect(events[2]!.payload).toMatchObject({
      data: { decision: d.key, title: 'Use provider A', supersedes: null },
    });
    expect(events[4]!.payload).toMatchObject({
      actor: { kind: 'human' },
      data: { task: task.key, from: 'todo', to: 'in_progress', plan: plan.key, spec: 'SPEC-1' },
    });
    expect(JSON.stringify(events)).not.toContain('SECRET-CONTENT');
  });

  it('is written in the same transaction as the change: rollback leaves no event', async () => {
    const project = await ctxDb()
      .selectFrom('projects')
      .select('id')
      .where('key', '=', t.key)
      .executeTakeFirstOrThrow();
    const entry = {
      projectId: project.id,
      action: 'decision.accepted',
      objectType: 'decision',
      objectId: `${t.key}/ADR-9`,
      after: { title: 'Rolled back' },
    };
    await expect(
      ctxDb()
        .transaction()
        .execute(async (trx) => {
          await appendAudit(trx, t.maintainer, entry);
          const inside = await trx
            .selectFrom('domain_events')
            .select('id')
            .where('project_id', '=', project.id)
            .execute();
          expect(inside).toHaveLength(1); // visible inside the transaction …
          throw new Error('rollback');
        }),
    ).rejects.toThrow('rollback');
    expect(await eventsOf(t.key)).toEqual([]); // … and gone with it.

    // A service call that fails after loading (version mismatch) emits nothing either.
    await createSpec(ctx(t.contributor), t.key, { title: 'X' });
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
    await expectCode(approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 1), 'VERSION_MISMATCH');
    expect((await eventsOf(t.key)).map((e) => e.type)).toEqual(['spec.revision.submitted']);

    // Committed: the event's time is the transaction time of the audit entry.
    await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
    const ev = (await eventsOf(t.key)).at(-1)!;
    const audit = await ctxDb()
      .selectFrom('audit_log')
      .select('at')
      .where('action', '=', 'spec.revision_approved')
      .where('object_id', '=', `${t.key}/SPEC-1/1`)
      .executeTakeFirstOrThrow();
    expect(ev.type).toBe('spec.revision.approved');
    expect(Math.abs(ev.created_at.getTime() - audit.at.getTime())).toBeLessThan(1000);
  });
});

describe('integration adapters (ADR-12)', () => {
  it('registered adapters receive events from the outbox, at least once with retry', async () => {
    const received: DomainEvent[] = [];
    let failOnce = true;
    const adapter: IntegrationAdapter = {
      id: 'test-adapter',
      async onEvent(event) {
        if (event.project.key !== t.key) return;
        if (failOnce) {
          failOnce = false;
          throw new Error('temporary outage');
        }
        received.push(event);
      },
    };
    const adapters = new AdapterRegistry();
    adapters.register(adapter);
    expect(() => adapters.register(adapter)).toThrow(/already registered/);
    expect(() => adapters.register({ id: 'Bad Id', onEvent: async () => {} })).toThrow();

    await approvedSpec();
    // A newly registered adapter also receives the backlog of all earlier events in this
    // database; a large batch keeps the test independent of other suites.
    const opts = { adapters, retryBaseMs: 1, batchSize: 100_000 };
    await runOutboxOnce(ctxDb(), opts);
    // One of the two events of this project failed and is pending with the error recorded.
    const ids = (await eventsOf(t.key)).map((e) => e.id);
    const first = await ctxDb()
      .selectFrom('adapter_deliveries')
      .select(['status', 'attempt', 'last_error'])
      .where('adapter_id', '=', 'test-adapter')
      .where('event_id', 'in', ids)
      .orderBy('status')
      .execute();
    expect(first).toEqual([
      { status: 'pending', attempt: 1, last_error: 'temporary outage' },
      { status: 'succeeded', attempt: 1, last_error: null },
    ]);
    expect(received).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 20));
    await runOutboxOnce(ctxDb(), opts);
    expect(received.map((e) => e.type).sort()).toEqual([
      'spec.revision.approved',
      'spec.revision.submitted',
    ]);
    const approved = received.find((e) => e.type === 'spec.revision.approved')!;
    expect(approved).toMatchObject({
      id: expect.any(String),
      createdAt: expect.any(String),
      project: { key: t.key },
      actor: { kind: 'human', label: t.maintainer.displayName },
      data: { spec: 'SPEC-1', revision: 1 },
    });
    const states = await ctxDb()
      .selectFrom('adapter_deliveries as d')
      .innerJoin('domain_events as e', 'e.id', 'd.event_id')
      .innerJoin('projects as p', 'p.id', 'e.project_id')
      .select(['d.status'])
      .where('p.key', '=', t.key)
      .execute();
    expect(states.map((s) => s.status)).toEqual(['succeeded', 'succeeded']);
  });
});

describe('SSRF protection', () => {
  it('blocks private, loopback, link-local and reserved addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      'not-an-ip',
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', '::ffff:1.1.1.1'])
      expect(isBlockedAddress(ip), ip).toBe(false);
  });

  it('rejects unsafe URLs before connecting', () => {
    expect(webhookUrlProblem('ftp://example.com/', false)).toMatch(/http/);
    expect(webhookUrlProblem('https://user:pw@example.com/', false)).toMatch(/credentials/);
    expect(webhookUrlProblem('http://127.0.0.1:8080/', false)).toMatch(/private/);
    expect(webhookUrlProblem('http://[::1]/', false)).toMatch(/private/);
    expect(webhookUrlProblem('http://localhost/', false)).toMatch(/private/);
    expect(webhookUrlProblem('http://169.254.169.254/latest/meta-data', false)).toMatch(/private/);
    expect(webhookUrlProblem('https://hooks.example.com/x', false)).toBeNull();
    expect(webhookUrlProblem('http://127.0.0.1:8080/', true)).toBeNull();
  });

  it('checks the resolved address at connect time (DNS rebinding)', async () => {
    // `localhost` resolves to a loopback address; the guarded lookup refuses it.
    expect(isBlockedAddress((await lookup('localhost')).address)).toBe(true);
    const err = await new Promise<Error | null>((resolve) =>
      guardedLookup(false)('localhost', {}, (e) => resolve(e)),
    );
    expect(err?.message).toMatch(/blocked/);
    const ok = await new Promise<string>((resolve, reject) =>
      guardedLookup(true)('localhost', {}, (e, address) =>
        e ? reject(e) : resolve(String(address)),
      ),
    );
    expect(isBlockedAddress(ok)).toBe(true);
    // postJson never connects to a blocked literal address.
    const r = await postJson(
      'http://169.254.169.254/',
      '{}',
      {},
      {
        timeoutMs: 1000,
        allowPrivate: false,
      },
    );
    expect(r).toMatchObject({ status: null, error: expect.stringMatching(/^blocked/) });
  });
});
