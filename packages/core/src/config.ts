import { randomBytes } from 'node:crypto';
import { z } from 'zod';

/**
 * Configuration from environment variables only (REQ-1.25). Secrets are never logged.
 */
const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().default(3000),
  MCP_PORT: z.coerce.number().int().default(3001),
  PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  /** Public URL of the MCP endpoint, shown to admins in the UI (optional). */
  MCP_PUBLIC_URL: z
    .union([z.literal(''), z.string().url()])
    .optional()
    .transform((v) => v || undefined),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DEV_LOGIN: bool,
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().positive().default(120),
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  OIDC_SCOPES: z.string().default('openid profile email'),
  BOOTSTRAP_ADMIN_EMAIL: z.string().optional(),
  SEED_SAMPLE_DATA: bool,
  WEB_DIST: z.string().optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters').optional(),
  /** Encrypts webhook secrets at rest (AES-256-GCM, ADR-12). Required to create or deliver webhooks. */
  WEBHOOK_SECRET_KEY: z
    .union([z.literal(''), z.string().min(32, 'WEBHOOK_SECRET_KEY must be at least 32 characters')])
    .optional()
    .transform((v) => v || undefined),
  /** Allow webhook targets on private, loopback and link-local addresses (development/test). */
  WEBHOOK_ALLOW_PRIVATE: bool,
  /** Interval of the outbox worker in the app process (0 disables it). */
  OUTBOX_INTERVAL_MS: z.coerce.number().int().min(0).default(2000),
  /** Requests per window and client IP on /auth/* (0 disables the limit). */
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(0).default(30),
  /** Writes per window and agent token on /api/v1 (0 disables the limit). */
  RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(0).default(300),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  /** Comma-separated Host names the MCP server accepts (DNS rebinding protection); empty: any. */
  MCP_ALLOWED_HOSTS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
});

export type Config = Omit<z.infer<typeof schema>, 'SESSION_SECRET'> & {
  oidcEnabled: boolean;
  /** Secret for signed cookies (OIDC state). Generated per process outside production. */
  SESSION_SECRET: string;
  /** True if SESSION_SECRET was not configured and a random one was generated (log a warning). */
  sessionSecretGenerated: boolean;
};

/** One random development secret per process, so repeated loadConfig calls agree. */
let generatedSecret: string | undefined;

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new ConfigError(`Invalid configuration: ${fields}`);
  }
  const c = parsed.data;
  if (c.NODE_ENV === 'production' && c.DEV_LOGIN) {
    throw new ConfigError(
      'DEV_LOGIN=true is not allowed with NODE_ENV=production. Configure OIDC (OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET) instead.',
    );
  }
  const oidcEnabled = Boolean(c.OIDC_ISSUER && c.OIDC_CLIENT_ID);
  if (c.NODE_ENV === 'production' && !oidcEnabled) {
    throw new ConfigError('Production requires OIDC_ISSUER and OIDC_CLIENT_ID.');
  }
  if (c.NODE_ENV === 'production' && !c.SESSION_SECRET) {
    throw new ConfigError(
      'Production requires SESSION_SECRET (at least 32 characters, e.g. openssl rand -base64 48).',
    );
  }
  const sessionSecretGenerated = !c.SESSION_SECRET;
  const SESSION_SECRET =
    c.SESSION_SECRET ?? (generatedSecret ??= randomBytes(32).toString('base64url'));
  return { ...c, oidcEnabled, SESSION_SECRET, sessionSecretGenerated };
}
