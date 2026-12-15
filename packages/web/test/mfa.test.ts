import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import type { MfaStatus } from '../src/api/types';
import {
  cleanTotpInput,
  isReauthRequired,
  isSecondFactorStep,
  oidcReauthUrl,
  qrPath,
  reauthOptions,
  recoveryCodesText,
  validTotpCode,
} from '../src/lib/mfa';

/** Second factor in the web UI (REQ-1.33). */
describe('second factor helpers', () => {
  it('recognises REAUTH_REQUIRED and the 202 second sign-in step', () => {
    expect(isReauthRequired(new ApiError(403, { code: 'REAUTH_REQUIRED' }))).toBe(true);
    expect(isReauthRequired(new ApiError(403, { code: 'FORBIDDEN' }))).toBe(false);
    expect(isReauthRequired(new Error('x'))).toBe(false);
    expect(
      isSecondFactorStep({ next: 'verify', methods: ['totp'], expiresAt: '2026-12-15T10:00:00Z' }),
    ).toBe(true);
    expect(isSecondFactorStep({ id: 'u', displayName: 'U', email: null })).toBe(false);
  });

  it('cleans pasted TOTP codes', () => {
    expect(cleanTotpInput(' 123 456 ')).toBe('123456');
    expect(cleanTotpInput('12-34-56-78')).toBe('123456');
    expect(validTotpCode('123456')).toBe(true);
    expect(validTotpCode('12345')).toBe(false);
    expect(validTotpCode('12345a')).toBe(false);
  });

  it('offers the right re-authentication', () => {
    const status = (totp: boolean, passkeys: number): Pick<MfaStatus, 'totp' | 'passkeys'> => ({
      totp: { enabled: totp, confirmedAt: null },
      passkeys: Array.from({ length: passkeys }, (_, i) => ({
        id: String(i),
        name: 'k',
        createdAt: '',
        lastUsedAt: null,
        deviceType: 'singleDevice' as const,
        backedUp: false,
      })),
    });
    expect(reauthOptions('local', status(false, 0))).toEqual(['password']);
    expect(reauthOptions('local', status(true, 0))).toEqual(['totp']);
    expect(reauthOptions('local', status(true, 2))).toEqual(['passkey', 'totp']);
    expect(reauthOptions('dev', status(false, 0))).toEqual(['dev']);
    expect(reauthOptions('oidc', undefined)).toEqual(['oidc']);
    expect(oidcReauthUrl('/account')).toBe('/auth/login?reauth=1&returnTo=%2Faccount');
    expect(oidcReauthUrl('//evil.test')).toBe('/auth/login?reauth=1&returnTo=%2Faccount');
  });

  it('renders the otpauth URI as a QR code path and the recovery codes as text', () => {
    const uri =
      'otpauth://totp/SpecHub:a%40b.test?secret=JBSWY3DPEHPK3PXP&issuer=SpecHub&algorithm=SHA1&digits=6&period=30';
    const qr = qrPath(uri);
    // Version 5 or 6 at level M for this length: 37 or 41 modules plus 2 × 4 quiet zone.
    expect([45, 49]).toContain(qr.size);
    expect(qr.path).toMatch(/^(M\d+ \d+h1v1h-1z)+$/);
    // The quiet zone stays light.
    expect(qr.path).not.toMatch(/M[0-3] /);
    expect(qrPath(uri)).toEqual(qr);
    expect(recoveryCodesText(['aaaa-bbbb', 'cccc-dddd'], 'Codes')).toBe(
      'Codes\n\naaaa-bbbb\ncccc-dddd\n',
    );
  });
});
