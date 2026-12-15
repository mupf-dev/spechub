import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { DomainError } from '../errors.ts';

/**
 * Webhook secrets (ADR-12). The secret must be usable for HMAC, so it is stored encrypted
 * (AES-256-GCM) with a key derived from WEBHOOK_SECRET_KEY: SHA-256 of the configured value.
 * Stored format: `v1.<iv>.<tag>.<ciphertext>` (base64url). Secrets are never logged or audited.
 */
export type IntegrationSettings = {
  /** WEBHOOK_SECRET_KEY; without it webhooks can be neither created nor delivered. */
  secretKey?: string | undefined;
  /** WEBHOOK_ALLOW_PRIVATE: deliver to private, loopback and link-local addresses (dev/test). */
  allowPrivate?: boolean | undefined;
  /** OUTBOUND_ALLOWED_HOSTS (REQ-1.36): only these hosts are reached; empty: any public host. */
  outboundAllowedHosts?: string[] | undefined;
};

let settings: IntegrationSettings = {};

/** Called once at startup (buildApp) with values from the configuration. */
export function configureIntegrations(s: IntegrationSettings): void {
  settings = { ...s };
}

export function integrationSettings(): Readonly<IntegrationSettings> {
  return settings;
}

const keyOf = (secretKey: string) => createHash('sha256').update(secretKey, 'utf8').digest();

export function missingSecretKey(): DomainError {
  return new DomainError('NOT_CONFIGURED', 'Webhooks are not configured on this server.', {
    hint: 'An operator must set WEBHOOK_SECRET_KEY (at least 32 characters) and restart SpecHub.',
  });
}

function requireKey(): Buffer {
  if (!settings.secretKey) throw missingSecretKey();
  return keyOf(settings.secretKey);
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', requireKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), ct]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(stored: string): string {
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('unknown secret format');
  const decipher = createDecipheriv('aes-256-gcm', requireKey(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString(
    'utf8',
  );
}

/** New webhook secret: `whsec_` + 32 random bytes (base64url). */
export const newWebhookSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

/**
 * `X-SpecHub-Signature` value: `sha256=` + hex HMAC-SHA256 over `<timestamp>.<body>` with the
 * secret (UTF-8 string, including the `whsec_` prefix) as key.
 */
export function signWebhook(secret: string, timestamp: number | string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}
