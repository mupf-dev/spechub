import type { z } from 'zod';
import { DomainError, validation } from '../errors.ts';

/** Validates service input with a shared schema; Zod issues become VALIDATION_FAILED. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const issues = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  const first = issues[0];
  throw validation(first ? `${first.path || 'input'}: ${first.message}` : 'Invalid input', {
    issues,
  });
}

/** Postgres unique violation (SQLSTATE 23505). */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === '23505';
}

export function humanOnly(actorKind: string, what: string): void {
  if (actorKind !== 'human') throw new DomainError('FORBIDDEN', `Only humans can ${what}.`);
}

export const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
