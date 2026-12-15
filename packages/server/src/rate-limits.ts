import { DomainError, RateLimiter, rateLimitKey, type Config } from '@spechub/core';
import type { FastifyInstance } from 'fastify';

/**
 * Expensive REST operations (REQ-1.36), matched on the route pattern: exports, search, context
 * bundles, bulk proposal decisions, OSCAL import, catalog update checks (outgoing fetch) and the
 * audit chain verification. They have their own, lower budget per actor.
 */
const EXPENSIVE: RegExp[] = [
  /\/export$/,
  /\/compliance\/soa$/,
  /^\/api\/v1\/search$/,
  /\/(specs\/:spec|tasks\/:task)\/context$/,
  /\/compliance\/proposals\/(accept|reject)$/,
  /\/chat-decisions\/batch-confirm$/,
  /^\/api\/v1\/catalogs\/import(\/preview)?$/,
  /\/update-source\/check$/,
  /^\/api\/v1\/audit\/verify$/,
];

export const isExpensiveRoute = (pattern: string | undefined): boolean =>
  !!pattern && EXPENSIVE.some((re) => re.test(pattern));

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export const rateLimited = (what: string, retryAfterSeconds: number) =>
  new DomainError('RATE_LIMITED', `Too many ${what}. Retry in ${retryAfterSeconds} s.`, {
    hint: 'Wait until the time given in the Retry-After header and slow down; agents should back off exponentially.',
  });

/**
 * Per-actor limits on /api (REQ-1.36): reads, writes and expensive operations each have their
 * own budget per session, agent token or API key (anonymous calls: per client IP). Registered
 * after the auth hook, so the actor is known.
 */
export function registerApiRateLimits(app: FastifyInstance, config: Config): void {
  const windowMs = config.RATE_LIMIT_WINDOW_SECONDS * 1000;
  const read = new RateLimiter(config.RATE_LIMIT_READ_MAX, windowMs);
  const write = new RateLimiter(config.RATE_LIMIT_WRITE_MAX, windowMs);
  const expensive = new RateLimiter(config.RATE_LIMIT_EXPENSIVE_MAX, windowMs);
  if (read.max <= 0 && write.max <= 0 && expensive.max <= 0) return;
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const key = rateLimitKey(req.auth?.actor, {
      sessionToken: req.auth?.sessionToken,
      ip: req.ip,
    });
    const [limiter, what] = isExpensiveRoute(req.routeOptions.url)
      ? [expensive, 'expensive requests (exports, search, context bundles, bulk operations)']
      : SAFE.has(req.method)
        ? [read, 'read requests']
        : [write, 'write requests'];
    const r = limiter.hit(key);
    if (!r.ok) {
      reply.header('Retry-After', String(r.retryAfterSeconds));
      req.log.warn(
        { event: 'rate_limit.exceeded', limit: limiter.max, kind: key.split(':')[0] },
        'rate limit exceeded',
      );
      throw rateLimited(what, r.retryAfterSeconds);
    }
  });
}
