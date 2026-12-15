import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { devPersonalDataKey } from './personal-data.ts';

/**
 * Configuration from environment variables only (REQ-1.25). Secrets are never logged.
 */
const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const optionalUrl = z
  .union([z.literal(''), z.string().url()])
  .optional()
  .transform((v) => v || undefined);
const commaList = (v: string | undefined): string[] =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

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
  /** Sign-in methods (ADR-25): comma list from `oidc`, `local`. Default: `oidc` if configured, else `local`. */
  AUTH_METHODS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((m) => m.trim().toLowerCase())
        .filter(Boolean),
    ),
  /** Extra context words new passwords must not contain (REQ-1.34), comma-separated. */
  PASSWORD_CONTEXT_WORDS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((w) => w.trim())
        .filter(Boolean),
    ),
  /** Check new passwords against breached ones via k-anonymity (HIBP); off for offline setups. */
  PASSWORD_BREACH_CHECK: z
    .enum(['on', 'off', ''])
    .optional()
    .transform((v) => v === 'on'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  SESSION_IDLE_MINUTES: z.coerce.number().positive().default(120),
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  OIDC_SCOPES: z.string().default('openid profile email'),
  /** OIDC sign-in requires one of these `amr` values in the ID token (REQ-1.33), e.g. `mfa`. */
  OIDC_REQUIRED_AMR: z.string().optional().transform(commaList),
  /** OIDC sign-in requires one of these `acr` values in the ID token (REQ-1.33). */
  OIDC_REQUIRED_ACR: z.string().optional().transform(commaList),
  /**
   * Key for TOTP secrets at rest (REQ-1.33). Optional: without it the key is derived from
   * SESSION_SECRET (then rotating SESSION_SECRET invalidates all TOTP enrolments).
   */
  MFA_SECRET_KEY: z
    .union([z.literal(''), z.string().min(32, 'MFA_SECRET_KEY must be at least 32 characters')])
    .optional()
    .transform((v) => v || undefined),
  BOOTSTRAP_ADMIN_EMAIL: z.string().optional(),
  SEED_SAMPLE_DATA: bool,
  WEB_DIST: z.string().optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters').optional(),
  /** Encrypts webhook secrets at rest (AES-256-GCM, ADR-12). Required to create or deliver webhooks. */
  WEBHOOK_SECRET_KEY: z
    .union([z.literal(''), z.string().min(32, 'WEBHOOK_SECRET_KEY must be at least 32 characters')])
    .optional()
    .transform((v) => v || undefined),
  /**
   * Master key for personal data (REQ-1.38, ADR-26): wraps the per-person keys that encrypt
   * names and e-mail addresses in the audit log. Required in production.
   */
  PERSONAL_DATA_KEY: z
    .union([z.literal(''), z.string().min(32, 'PERSONAL_DATA_KEY must be at least 32 characters')])
    .optional()
    .transform((v) => v || undefined),
  /** Former PERSONAL_DATA_KEY values (comma-separated), accepted while keys are re-wrapped. */
  PERSONAL_DATA_KEY_PREVIOUS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    ),
  /** Operator's privacy notice and imprint, linked on the login page and in the footer. */
  PRIVACY_URL: optionalUrl,
  IMPRINT_URL: optionalUrl,
  /** Retention (REQ-1.38): days after which ended sessions are deleted. */
  RETENTION_SESSIONS_DAYS: z.coerce.number().int().min(0).default(7),
  /** Days after which dispatched outbox events and finished deliveries are deleted. */
  RETENTION_OUTBOX_DAYS: z.coerce.number().int().min(1).default(30),
  /** Days after which used or expired one-time links (setup, invite, reset) are deleted. */
  RETENTION_LINKS_DAYS: z.coerce.number().int().min(0).default(30),
  /** Interval of the retention job in the app process (0 disables it); daily. */
  RETENTION_INTERVAL_MS: z.coerce.number().int().min(0).default(86_400_000),
  /** Allow webhook targets on private, loopback and link-local addresses (development/test). */
  WEBHOOK_ALLOW_PRIVATE: bool,
  /** Interval of the outbox worker in the app process (0 disables it). */
  OUTBOX_INTERVAL_MS: z.coerce.number().int().min(0).default(2000),
  /** Interval of the deviation check (ADR-23) in the app process (0 disables it); hourly. */
  DEVIATION_CHECK_INTERVAL_MS: z.coerce.number().int().min(0).default(3_600_000),
  /** How often the server looks for due catalog update sources (REQ-2.8; 0 disables the job). */
  CATALOG_UPDATE_INTERVAL_MS: z.coerce.number().int().min(0).default(3_600_000),
  /**
   * Owner connection for migrations (REQ-1.35). When set, migrations and grants run with it and
   * DATABASE_URL is the runtime role (DML only). Unset: DATABASE_URL does both (warning).
   */
  MIGRATION_DATABASE_URL: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  /**
   * Proxies whose X-Forwarded-* headers are trusted (REQ-1.35): unset/`false` (default, the
   * socket address counts), a hop count (`1`), or a comma list of IPs/CIDRs. `true` trusts every
   * peer and is only safe when the app is reachable through the proxy alone.
   */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v, ctx): boolean | number | string[] => {
      const s = (v ?? '').trim().toLowerCase();
      if (s === '' || s === 'false') return false;
      if (s === 'true') return true;
      if (/^\d+$/.test(s)) return Number(s);
      const list = s
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const ipish = /^[0-9a-f:.]+(\/\d{1,3})?$/;
      const named = new Set(['loopback', 'linklocal', 'uniquelocal']);
      for (const p of list) {
        if (!ipish.test(p) && !named.has(p)) {
          ctx.addIssue({ code: 'custom', message: `TRUST_PROXY: invalid entry ${p}` });
          return z.NEVER;
        }
      }
      return list;
    }),
  /** Requests per window and client IP on /auth/* (0 disables the limit). */
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(0).default(30),
  /** Reads (GET/HEAD) per window and actor on /api (REQ-1.36; 0 disables the limit). */
  RATE_LIMIT_READ_MAX: z.coerce.number().int().min(0).default(1200),
  /** Writes per window and actor on /api (session, agent token, API key; 0 disables). */
  RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(0).default(300),
  /**
   * Expensive operations per window and actor (REQ-1.36): exports, search, context bundles,
   * bulk proposal decisions, OSCAL import, audit verification; REST and MCP (0 disables).
   */
  RATE_LIMIT_EXPENSIVE_MAX: z.coerce.number().int().min(0).default(60),
  /** MCP requests per window and agent token (0 disables the limit). */
  RATE_LIMIT_MCP_MAX: z.coerce.number().int().min(0).default(600),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  /**
   * Outgoing requests (webhooks, catalog update sources) only to these hosts (REQ-1.36):
   * comma list of host names, `*.example.com` for subdomains. Empty: any public host.
   */
  OUTBOUND_ALLOWED_HOSTS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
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

export type AuthMethod = 'oidc' | 'local';
export const AUTH_METHOD_VALUES: readonly AuthMethod[] = ['oidc', 'local'];

export type Config = Omit<
  z.infer<typeof schema>,
  'SESSION_SECRET' | 'AUTH_METHODS' | 'PERSONAL_DATA_KEY'
> & {
  /** Enabled sign-in methods (ADR-25); the dev login is separate (DEV_LOGIN). */
  AUTH_METHODS: AuthMethod[];
  oidcEnabled: boolean;
  localEnabled: boolean;
  /** Secret for signed cookies (OIDC state). Generated per process outside production. */
  SESSION_SECRET: string;
  /** True if SESSION_SECRET was not configured and a random one was generated (log a warning). */
  sessionSecretGenerated: boolean;
  /** PERSONAL_DATA_KEY, or outside production a key derived from SESSION_SECRET. */
  PERSONAL_DATA_KEY: string;
  /** True if PERSONAL_DATA_KEY was not configured and derived from SESSION_SECRET (warn). */
  personalDataKeyDerived: boolean;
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
      'DEV_LOGIN=true is not allowed with NODE_ENV=production. Use AUTH_METHODS=local (local accounts) or configure OIDC instead.',
    );
  }
  const oidcConfigured = Boolean(c.OIDC_ISSUER && c.OIDC_CLIENT_ID);
  const unknown = c.AUTH_METHODS.filter((m) => !AUTH_METHOD_VALUES.includes(m as AuthMethod));
  if (unknown.length > 0) {
    throw new ConfigError(
      `AUTH_METHODS: unknown method(s) ${unknown.join(', ')}; allowed are oidc and local.`,
    );
  }
  const methods: AuthMethod[] =
    c.AUTH_METHODS.length > 0
      ? AUTH_METHOD_VALUES.filter((m) => c.AUTH_METHODS.includes(m))
      : [oidcConfigured ? 'oidc' : 'local'];
  const oidcEnabled = methods.includes('oidc');
  const localEnabled = methods.includes('local');
  if (oidcEnabled && !oidcConfigured) {
    throw new ConfigError(
      'AUTH_METHODS contains oidc, but OIDC_ISSUER and OIDC_CLIENT_ID are not set.',
    );
  }
  if (c.NODE_ENV === 'production' && !c.SESSION_SECRET) {
    throw new ConfigError(
      'Production requires SESSION_SECRET (at least 32 characters, e.g. openssl rand -base64 48).',
    );
  }
  if (c.NODE_ENV === 'production' && !c.PERSONAL_DATA_KEY) {
    throw new ConfigError(
      'Production requires PERSONAL_DATA_KEY (at least 32 characters, e.g. openssl rand -base64 48); it encrypts personal data in the audit log (ADR-26). Keep it in your secret store and back it up separately from the database.',
    );
  }
  const sessionSecretGenerated = !c.SESSION_SECRET;
  const SESSION_SECRET =
    c.SESSION_SECRET ?? (generatedSecret ??= randomBytes(32).toString('base64url'));
  return {
    ...c,
    AUTH_METHODS: methods,
    oidcEnabled,
    localEnabled,
    SESSION_SECRET,
    sessionSecretGenerated,
    // Development fallback: derived from SESSION_SECRET if set, else from a fixed, public
    // development value, so the app and MCP processes agree across restarts.
    PERSONAL_DATA_KEY: c.PERSONAL_DATA_KEY ?? devPersonalDataKey(c.SESSION_SECRET),
    personalDataKeyDerived: !c.PERSONAL_DATA_KEY,
  };
}
