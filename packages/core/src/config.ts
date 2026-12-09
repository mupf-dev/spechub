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
});

export type Config = z.infer<typeof schema> & { oidcEnabled: boolean };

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
  return { ...c, oidcEnabled };
}
