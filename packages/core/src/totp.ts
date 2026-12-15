import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP (RFC 6238) on top of HOTP (RFC 4226) with node:crypto only (REQ-1.33, ADR-34).
 * SpecHub issues SHA-1, 30-second steps and 6 digits (what every authenticator app supports);
 * the algorithm and digits are parameters so the RFC test vectors can be checked.
 */
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Accepted clock drift in steps on either side. */
export const TOTP_WINDOW = 1;
/** 20 random bytes = 160 bits, the HMAC-SHA-1 block recommendation of RFC 4226. */
export const TOTP_SECRET_BYTES = 20;

export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding (the otpauth `secret` format). */
export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 (case-insensitive, spaces and padding ignored); throws on other characters. */
export function base32Decode(s: string): Buffer {
  const clean = s.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = (): Buffer => randomBytes(TOTP_SECRET_BYTES);

/** HOTP value for a counter (RFC 4226 section 5.3, dynamic truncation). */
export function hotp(
  key: Uint8Array,
  counter: number,
  digits = TOTP_DIGITS,
  algorithm: TotpAlgorithm = 'sha1',
): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, key).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The 30-second step of a point in time (RFC 6238 `T`). */
export const totpStep = (timeMs: number): number => Math.floor(timeMs / 1000 / TOTP_STEP_SECONDS);

export function totp(
  key: Uint8Array,
  timeMs: number,
  digits = TOTP_DIGITS,
  algorithm: TotpAlgorithm = 'sha1',
): string {
  return hotp(key, totpStep(timeMs), digits, algorithm);
}

/** Normalises user input: digits only (spaces and dashes from copy & paste are dropped). */
export const normalizeTotpCode = (code: string): string => code.replace(/[\s-]/g, '');

/**
 * Checks a code against the steps around `timeMs` (±TOTP_WINDOW) and returns the matching step,
 * or null. Only steps after `lastUsedStep` count, so every code can be used once (replay
 * protection); the caller stores the returned step atomically.
 */
export function verifyTotp(
  key: Uint8Array,
  code: string,
  timeMs: number,
  lastUsedStep = -1,
): number | null {
  const c = normalizeTotpCode(code);
  if (!/^\d{6}$/.test(c)) return null;
  const now = totpStep(timeMs);
  let match: number | null = null;
  for (let step = now - TOTP_WINDOW; step <= now + TOTP_WINDOW; step++) {
    // Compare every candidate in constant time, without an early exit.
    const ok = timingSafeEqual(Buffer.from(hotp(key, step)), Buffer.from(c));
    if (ok && step > lastUsedStep && match === null) match = step;
  }
  return match;
}

/** Key URI for authenticator apps (Google Authenticator key URI format). */
export function otpauthUri(p: { issuer: string; account: string; secret: string }): string {
  const label = `${encodeURIComponent(p.issuer)}:${encodeURIComponent(p.account)}`;
  const q = new URLSearchParams({
    secret: p.secret,
    issuer: p.issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${q.toString()}`;
}
