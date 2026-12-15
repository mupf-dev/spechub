import { encode } from 'uqr';
import { ApiError } from '../api/client';
import type { Me, MfaStatus, SecondFactorStep } from '../api/types';

/** Second factor in the UI (REQ-1.33). */

/** The server asks for a re-authentication (5 minutes) before a sensitive change. */
export const isReauthRequired = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.problem.code === 'REAUTH_REQUIRED';

/** A sign-in answer (200 Me, 202 second step). */
export const isSecondFactorStep = (x: Me | SecondFactorStep): x is SecondFactorStep =>
  'next' in x && 'methods' in x;

/** Keeps the digits of a typed or pasted TOTP code (at most 6). */
export const cleanTotpInput = (s: string): string => s.replace(/\D/g, '').slice(0, 6);
export const validTotpCode = (s: string): boolean => /^\d{6}$/.test(s);

/** Recovery codes as a text file for download or the clipboard. */
export function recoveryCodesText(codes: string[], heading: string): string {
  return `${heading}\n\n${codes.join('\n')}\n`;
}

export type ReauthOption = 'passkey' | 'totp' | 'password' | 'dev' | 'oidc';

/**
 * How the user can re-authenticate: with a second factor if they have one (password then does
 * not count), else with the password; dev-login users confirm, OIDC users sign in again.
 */
export function reauthOptions(
  method: Me['method'],
  status: Pick<MfaStatus, 'totp' | 'passkeys'> | undefined,
): ReauthOption[] {
  if (method === 'dev') return ['dev'];
  if (method !== 'local') return ['oidc'];
  const out: ReauthOption[] = [];
  if (status?.passkeys.length) out.push('passkey');
  if (status?.totp.enabled) out.push('totp');
  return out.length > 0 ? out : ['password'];
}

/** OIDC re-authentication: a forced new sign-in that returns to the current page. */
export function oidcReauthUrl(pathname: string): string {
  const back = /^\/(?!\/)[A-Za-z0-9/_-]{0,200}$/.test(pathname) ? pathname : '/account';
  return `/auth/login?reauth=1&returnTo=${encodeURIComponent(back)}`;
}

/** QR code of an otpauth URI as one SVG path (dark modules); `size` includes the quiet zone. */
export function qrPath(text: string): { size: number; path: string } {
  const qr = encode(text, { ecc: 'M', border: 4 });
  let path = '';
  qr.data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return { size: qr.size, path };
}
