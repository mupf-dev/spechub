import type { Transaction } from 'kysely';
import type { Actor, SystemActor } from '../actor.ts';
import type { Database } from '../db/types.ts';

/**
 * Domain events (ADR-12). They are written to the `domain_events` outbox in the same
 * transaction as the change and consumed by webhooks and integration adapters (at least once).
 *
 * Events are derived from the audit entry of the change (ADR-9): every domain change already
 * writes exactly one audit entry through `appendAudit` inside its transaction, so the outbox
 * row cannot exist without the change and vice versa. Payloads carry keys, ids and the actor –
 * never spec content.
 */
export const DOMAIN_EVENT_TYPES = [
  'spec.revision.submitted',
  'spec.revision.approved',
  'decision.accepted',
  'decision.rejected',
  'task.status_changed',
  // Phase 7 (SPEC-2, docs/contracts/phase7.md)
  'catalog.revision.approved',
  'catalog.update_available',
  'compliance.deviation_due',
  'compliance.deviation_overdue',
  'compliance.applicability_proposed',
] as const;
export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

/** Sent only by "test delivery"; never emitted by domain changes and not subscribable. */
export const PING_EVENT = 'webhook.ping';

export type EventActor = {
  kind: 'human' | 'agent' | 'system';
  label: string;
  /** User id (human) or agent id (agent); absent for system. */
  id?: string;
};

/** The JSON document delivered to webhooks and handed to adapters. */
export type DomainEvent = {
  /** Event id (UUID); stable across retries and redeliveries. */
  id: string;
  type: DomainEventType | typeof PING_EVENT;
  /** ISO 8601 time the change was committed (transaction time). */
  createdAt: string;
  project: { id: string; key: string };
  actor: EventActor;
  /** Event specific keys, see docs/operations.md "Webhooks". */
  data: Record<string, unknown>;
};

/** What is stored in `domain_events.payload` (everything except id, type and createdAt). */
export type StoredEventPayload = Pick<DomainEvent, 'project' | 'actor' | 'data'>;

export function eventActor(actor: Actor | SystemActor): EventActor {
  if (actor.kind === 'human') return { kind: 'human', label: actor.displayName, id: actor.userId };
  if (actor.kind === 'agent') return { kind: 'agent', label: actor.displayName, id: actor.agentId };
  return { kind: 'system', label: actor.displayName };
}

type AuditLike = {
  projectId: string | null;
  action: string;
  objectId: string;
  before?: unknown;
  after?: unknown;
};

const rec = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * Maps an audit entry to the domain event it implies (or null). Object ids have the form
 * `<PROJECT>/<SPEC-n>/<revision>`, `<PROJECT>/<ADR-n>` and `<PROJECT>/<TASK-n>`.
 */
export function domainEventForAudit(
  e: AuditLike,
): { type: DomainEventType; projectKey: string; data: Record<string, unknown> } | null {
  if (!e.projectId) return null;
  const parts = e.objectId.split('/');
  const projectKey = parts[0] ?? '';
  const before = rec(e.before);
  const after = rec(e.after);
  switch (e.action) {
    case 'spec.revision_submitted':
    case 'spec.revision_approved': {
      const revision = Number(parts[2]);
      const data: Record<string, unknown> = {
        spec: parts[1],
        revision,
        status: str(after.status),
      };
      if (e.action === 'spec.revision_approved') {
        data.approvedAt = str(after.approvedAt);
        data.approvedBy = Array.isArray(after.approvedBy) ? after.approvedBy : [];
        data.supersededRevision =
          typeof after.supersededRevision === 'number' ? after.supersededRevision : null;
      }
      return {
        type:
          e.action === 'spec.revision_approved'
            ? 'spec.revision.approved'
            : 'spec.revision.submitted',
        projectKey,
        data,
      };
    }
    case 'decision.accepted':
    case 'decision.superseded': {
      // `decision.superseded` is the audit action of an acceptance that supersedes another one.
      const view = e.action === 'decision.superseded' ? rec(after.decision) : after;
      const old = rec(after.superseded);
      return {
        type: 'decision.accepted',
        projectKey,
        data: {
          decision: parts[1],
          title: str(view.title),
          scope: str(view.scope),
          supersedes: e.action === 'decision.superseded' ? str(old.key) : null,
        },
      };
    }
    case 'decision.rejected':
      return {
        type: 'decision.rejected',
        projectKey,
        data: { decision: parts[1], title: str(after.title) },
      };
    case 'task.status_changed':
    case 'task.claimed': {
      const from = str(before.status);
      const to = str(after.status);
      if (from === to) return null;
      return {
        type: 'task.status_changed',
        projectKey,
        data: {
          task: parts[1],
          title: str(after.title),
          plan: str(after.plan),
          spec: str(after.spec),
          from,
          to,
          ...(after.forced === true && { forced: true }),
        },
      };
    }
    case 'deviation.reminded':
    case 'deviation.overdue': {
      // Object id `<PROJECT>/<CATALOG>/<controlId>` (the control ID may contain `/`).
      const dev = rec(after.deviation);
      return {
        type:
          e.action === 'deviation.reminded'
            ? 'compliance.deviation_due'
            : 'compliance.deviation_overdue',
        projectKey,
        data: {
          catalog: parts[1],
          control: parts.slice(2).join('/'),
          owner: rec(dev.owner).label ?? null,
          ownerId: rec(dev.owner).userId ?? null,
          deadline: str(dev.deadline),
          state: str(dev.state),
        },
      };
    }
    case 'applicability.proposed':
      return {
        type: 'compliance.applicability_proposed',
        projectKey,
        data: {
          catalog: parts[1],
          control: parts.slice(2).join('/'),
          proposal: str(after.id),
          status: str(rec(after.proposed).status),
        },
      };
    default:
      return null;
  }
}

/**
 * Writes a project-scoped domain event that has no project-level audit entry of its own, e.g.
 * `catalog.revision.approved` for every project subscribed to the catalog (the cause is the
 * workspace-level audit entry written in the same transaction).
 */
export async function emitProjectEvent(
  trx: Transaction<Database>,
  actor: Actor | SystemActor,
  e: {
    projectId: string;
    projectKey: string;
    type: DomainEventType;
    data: Record<string, unknown>;
  },
): Promise<void> {
  const payload: StoredEventPayload = {
    project: { id: e.projectId, key: e.projectKey },
    actor: eventActor(actor),
    data: e.data,
  };
  await trx
    .insertInto('domain_events')
    .values({ project_id: e.projectId, type: e.type, payload: JSON.stringify(payload) })
    .execute();
}

/** Writes the event implied by an audit entry into the outbox (same transaction). */
export async function emitEventForAudit(
  trx: Transaction<Database>,
  actor: Actor | SystemActor,
  e: AuditLike,
): Promise<void> {
  const ev = domainEventForAudit(e);
  if (!ev || !e.projectId) return;
  const payload: StoredEventPayload = {
    project: { id: e.projectId, key: ev.projectKey },
    actor: eventActor(actor),
    data: ev.data,
  };
  await trx
    .insertInto('domain_events')
    .values({ project_id: e.projectId, type: ev.type, payload: JSON.stringify(payload) })
    .execute();
}
