/**
 * Domain errors. Every error carries a stable machine code and, where useful, a hint that
 * tells the caller (human or agent) what to do instead. REST maps them to RFC 9457 problem
 * documents, MCP to tool errors (ADR-16).
 */
export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'HUMAN_APPROVAL_REQUIRED',
  'SCOPE_INSUFFICIENT',
  'CONFLICT',
  'VERSION_MISMATCH',
  'PRECONDITION_REQUIRED',
  'INVALID_TRANSITION',
  'REVISION_IMMUTABLE',
  'BASE_OUTDATED',
  'APPROVAL_BLOCKED',
  'RATE_LIMITED',
  'NOT_CONFIGURED',
  'REAUTH_REQUIRED',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const statusByCode: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  HUMAN_APPROVAL_REQUIRED: 403,
  SCOPE_INSUFFICIENT: 403,
  CONFLICT: 409,
  VERSION_MISMATCH: 412,
  PRECONDITION_REQUIRED: 428,
  INVALID_TRANSITION: 409,
  REVISION_IMMUTABLE: 409,
  BASE_OUTDATED: 409,
  APPROVAL_BLOCKED: 409,
  RATE_LIMITED: 429,
  NOT_CONFIGURED: 503,
  /** Recent authentication needed (REQ-1.33); 403, so clients do not treat it as signed out. */
  REAUTH_REQUIRED: 403,
};

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  readonly details: unknown;
  /** The permission that was refused (security event `authz.denied`, REQ-1.37); never sent. */
  declare permission?: string;

  constructor(
    code: ErrorCode,
    message: string,
    opts: { hint?: string; details?: unknown; permission?: string | undefined } = {},
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.hint = opts.hint;
    this.details = opts.details;
    if (opts.permission !== undefined) this.permission = opts.permission;
  }

  get status(): number {
    return statusByCode[this.code];
  }
}

export const notFound = (what: string) => new DomainError('NOT_FOUND', `${what} not found`);

export const validation = (message: string, details?: unknown) =>
  new DomainError('VALIDATION_FAILED', message, { details });
