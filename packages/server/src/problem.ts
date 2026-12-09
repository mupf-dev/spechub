import { DomainError } from '@spechub/core';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';

/** RFC 9457 problem document with SpecHub's stable `code` and `hint` (ADR-16). */
export type Problem = {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  hint?: string;
  instance?: string;
  requestId?: string;
  issues?: { path: string; message: string }[];
  /** Structured reasons, e.g. APPROVAL_BLOCKED: `{ openComments, blockingQuestions }`. */
  details?: unknown;
};

/** Domain codes whose `details` are part of the public problem document. */
const PUBLIC_DETAILS = new Set(['APPROVAL_BLOCKED']);

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  406: 'Not Acceptable',
  409: 'Conflict',
  412: 'Precondition Failed',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  428: 'Precondition Required',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

const CODE_BY_STATUS: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  406: 'NOT_ACCEPTABLE',
  409: 'CONFLICT',
  412: 'VERSION_MISMATCH',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  428: 'PRECONDITION_REQUIRED',
  429: 'RATE_LIMITED',
};

export function problem(
  status: number,
  code: string,
  detail: string,
  extra: { hint?: string | undefined; issues?: Problem['issues'] } = {},
): Problem {
  const p: Problem = {
    type: `urn:spechub:problem:${code.toLowerCase().replaceAll('_', '-')}`,
    title: TITLES[status] ?? 'Error',
    status,
    detail,
    code,
  };
  if (extra.hint) p.hint = extra.hint;
  if (extra.issues) p.issues = extra.issues;
  return p;
}

export function sendProblem(req: FastifyRequest, reply: FastifyReply, p: Problem): FastifyReply {
  p.instance = req.url.split('?')[0];
  p.requestId = String(req.id);
  return reply.code(p.status).type('application/problem+json; charset=utf-8').send(p);
}

const issuesOf = (details: unknown): Problem['issues'] => {
  if (
    details &&
    typeof details === 'object' &&
    Array.isArray((details as { issues?: unknown }).issues)
  ) {
    return (details as { issues: { path: string; message: string }[] }).issues.map((i) => ({
      path: String(i.path),
      message: String(i.message),
    }));
  }
  return undefined;
};

/** Converts any thrown error into a problem document. Unknown errors never leak internals. */
export function toProblem(err: unknown, req: FastifyRequest): Problem {
  if (err instanceof DomainError) {
    const p = problem(err.status, err.code, err.message, {
      hint: err.hint,
      issues: issuesOf(err.details),
    });
    if (PUBLIC_DETAILS.has(err.code) && err.details !== undefined) p.details = err.details;
    return p;
  }
  if (hasZodFastifySchemaValidationErrors(err)) {
    const where = (err as { validationContext?: string }).validationContext ?? 'request';
    const issues = err.validation.map((v) => {
      const path = (v.instancePath ?? '').replace(/^\//, '').replaceAll('/', '.');
      return { path: path ? `${where}.${path}` : where, message: v.message ?? 'Invalid value' };
    });
    const first = issues[0];
    return problem(
      400,
      'VALIDATION_FAILED',
      first ? `${first.path}: ${first.message}` : 'Invalid request',
      {
        issues,
        hint: 'Fix the listed fields and retry.',
      },
    );
  }
  if (err !== null && typeof err === 'object' && isResponseSerializationError(err)) {
    req.log.error({ err }, 'response serialization failed');
    return problem(500, 'INTERNAL', 'An unexpected error occurred.');
  }
  const fe = err as Partial<FastifyError>;
  const status = typeof fe.statusCode === 'number' ? fe.statusCode : 500;
  if (status >= 400 && status < 500) {
    return problem(
      status,
      CODE_BY_STATUS[status] ?? 'BAD_REQUEST',
      fe.message ?? TITLES[status] ?? 'Bad request',
    );
  }
  req.log.error({ err }, 'unhandled error');
  return problem(
    500,
    'INTERNAL',
    'An unexpected error occurred. Quote the request id when reporting it.',
  );
}
