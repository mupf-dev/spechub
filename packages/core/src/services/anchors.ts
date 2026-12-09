import type { Transaction } from 'kysely';
import type { Actor } from '../actor.ts';
import type { Db } from '../db/index.ts';
import type { ActorKind, Database, SpecRow } from '../db/types.ts';
import { validation } from '../errors.ts';
import { specKey } from '../model.ts';
import type { Anchor } from './review-store.ts';

type Exec = Db | Transaction<Database>;

/**
 * Checks that an anchor points into the spec: sections always exist; a requirement or
 * criterion must belong to this spec and exist in the given revision (comments) or in any
 * revision of the spec (questions).
 */
export async function validateAnchor(
  db: Exec,
  spec: SpecRow,
  anchor: Anchor,
  revisionId?: string,
): Promise<void> {
  if (anchor.kind === 'section') return;
  const m =
    anchor.kind === 'requirement'
      ? /^REQ-(\d+)\.(\d+)$/.exec(anchor.key)
      : /^AC-(\d+)\.(\d+)\.(\d+)$/.exec(anchor.key);
  const where = revisionId ? 'this revision' : `any revision of ${specKey(spec.number)}`;
  if (!m || Number(m[1]) !== spec.number) {
    throw validation(`${anchor.key} does not belong to ${specKey(spec.number)}.`, {
      issues: [{ path: 'anchor.key', message: `Not a key of ${specKey(spec.number)}` }],
    });
  }
  const q = db
    .selectFrom('requirements as q')
    .innerJoin('spec_revisions as r', 'r.id', 'q.revision_id')
    .leftJoin('acceptance_criteria as a', 'a.requirement_id', 'q.id')
    .select('q.id')
    .where('r.spec_id', '=', spec.id)
    .where('q.number', '=', Number(m[2]))
    .$if(revisionId !== undefined, (b) => b.where('r.id', '=', revisionId!))
    .$if(anchor.kind === 'criterion', (b) => b.where('a.number', '=', Number(m[3])));
  const found = await q.limit(1).executeTakeFirst();
  if (!found) {
    throw validation(`${anchor.key} does not exist in ${where}.`, {
      issues: [{ path: 'anchor.key', message: `Unknown ${anchor.kind}` }],
    });
  }
}

/** True if the stored actor columns denote the calling actor. */
export function isActor(
  actor: Actor,
  kind: ActorKind,
  userId: string | null,
  agentId: string | null,
): boolean {
  return actor.kind === 'human'
    ? kind === 'human' && userId === actor.userId
    : kind === 'agent' && agentId === actor.agentId;
}

export function actorColumns<P extends string>(
  prefix: P,
  actor: Actor,
): Record<`${P}_kind`, ActorKind> &
  Record<`${P}_user_id` | `${P}_agent_id`, string | null> &
  Record<`${P}_label`, string> {
  return {
    [`${prefix}_kind`]: actor.kind,
    [`${prefix}_user_id`]: actor.kind === 'human' ? actor.userId : null,
    [`${prefix}_agent_id`]: actor.kind === 'agent' ? actor.agentId : null,
    [`${prefix}_label`]: actor.displayName,
  } as never;
}
