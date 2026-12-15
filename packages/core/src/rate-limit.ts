import { createHash } from 'node:crypto';
import type { Actor } from './actor.ts';

/**
 * Fixed-window rate limiter per key (REQ-1.36), in process memory. Every instance (app, MCP)
 * keeps its own counters; with several replicas the effective limit is replicas × max.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  private nextSweep = 0;

  readonly max: number;
  readonly windowMs: number;
  private readonly now: () => number;

  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Counts one hit. `retryAfterSeconds` is set when the hit exceeds the limit. */
  hit(key: string): { ok: true } | { ok: false; retryAfterSeconds: number } {
    if (this.max <= 0) return { ok: true };
    const now = this.now();
    if (now >= this.nextSweep) {
      for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
      this.nextSweep = now + this.windowMs;
    }
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, w);
    }
    w.count += 1;
    if (w.count <= this.max) return { ok: true };
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((w.resetAt - now) / 1000)) };
  }
}

const shortHash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);

/**
 * Rate-limit key of a caller: the session (hashed token), the agent token, the personal API key,
 * or, for anonymous calls, the client IP.
 */
export function rateLimitKey(
  actor: Actor | null | undefined,
  opts: { sessionToken?: string | undefined; ip: string },
): string {
  if (actor?.kind === 'agent') return `token:${actor.tokenId}`;
  if (actor?.kind === 'human' && actor.apiKeyId) return `apikey:${actor.apiKeyId}`;
  if (actor && opts.sessionToken) return `session:${shortHash(opts.sessionToken)}`;
  if (actor?.kind === 'human') return `user:${actor.userId}`;
  return `ip:${opts.ip}`;
}
