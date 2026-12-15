import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fastifySwagger from '@fastify/swagger';
import {
  configureIntegrations,
  configureMfa,
  configurePasswordPolicy,
  DomainError,
  isReady,
  type Config,
  type Db,
} from '@spechub/core';
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { registerAuthHook, registerAuthRoutes, type AuthResolver } from './auth.ts';
import { problem, sendProblem, toProblem } from './problem.ts';
import { problemResponse } from './responses.ts';
import { registerAccountRoutes } from './routes-accounts.ts';
import { registerMfaRoutes } from './routes-mfa.ts';
import { registerSessionRoutes } from './routes-sessions.ts';
import { actorRef, pathOf, securityEvent } from './security-events.ts';
import { registerApiRoutes } from './routes.ts';
import { grantSampleAccess } from './seed.ts';

export const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

export type AppOptions = {
  /** Destination of the JSON log lines (default stdout). Tests capture it. */
  logStream?: NodeJS.WritableStream | { write(msg: string): void };
  /** Extra auth resolvers, tried before agent bearer tokens and session cookies. */
  authResolvers?: AuthResolver[];
  /** fetch for the password breach check (tests); default the global fetch. */
  passwordFetch?: typeof fetch;
};

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Log options: JSON, no bodies, secrets redacted, query strings of secret-bearing pages dropped. */
function loggerOptions(
  config: Config,
  stream: AppOptions['logStream'],
): FastifyServerOptions['logger'] {
  return {
    level: config.LOG_LEVEL,
    ...(stream && { stream }),
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["set-cookie"]',
        'res.headers["set-cookie"]',
        'res.headers.authorization',
        'req.headers["x-spechub-signature"]',
        'req.headers["proxy-authorization"]',
        // One-time links (setup, invitation, reset) can appear in the Referer of the SPA.
        'req.headers.referer',
      ],
      censor: '[redacted]',
    },
    serializers: {
      req(req: { method: string; url: string; headers: Record<string, unknown>; ip?: string }) {
        // OIDC callback and one-time link pages carry secrets in the query string.
        const url = /^\/(auth\/callback|setup|password)(\?|$)/.test(req.url)
          ? req.url.split('?')[0]
          : req.url;
        return { method: req.method, url, remoteAddress: req.ip, headers: req.headers };
      },
    },
  };
}

/**
 * Security headers (helmet) and rate limits (REQ-1.25). The CSP fits the built SPA: scripts and
 * styles from the app's own origin only (CodeMirror injects style elements, hence
 * 'unsafe-inline' for styles), images also from https and data URLs (Markdown), no framing.
 */
async function registerSecurity(app: FastifyInstance, config: Config): Promise<void> {
  const https = config.PUBLIC_URL.startsWith('https:');
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        ...(https && { upgradeInsecureRequests: [] }),
      },
    },
    hsts: https ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'same-origin' },
  });

  // Rate limits: sign-in endpoints per client IP, writes with agent tokens per token.
  await app.register(fastifyRateLimit, { global: false });
  const timeWindow = config.RATE_LIMIT_WINDOW_SECONDS * 1000;
  const limited = (what: string) => (req: FastifyRequest, ctx: { after?: unknown }) => {
    securityEvent(req, 'rate_limit.exceeded', { limit: what, path: pathOf(req) });
    return new DomainError(
      'RATE_LIMITED',
      `Too many ${what}. Retry in ${String(ctx.after ?? 'a moment')}.`,
      {
        hint: 'Wait until the time given in the Retry-After header and slow down; agents should back off exponentially.',
      },
    );
  };
  const authLimit =
    config.RATE_LIMIT_AUTH_MAX > 0
      ? app.rateLimit({
          max: config.RATE_LIMIT_AUTH_MAX,
          timeWindow,
          groupId: 'auth',
          keyGenerator: (req) => `auth:${req.ip}`,
          errorResponseBuilder: limited('sign-in requests'),
        })
      : null;
  const writeLimit =
    config.RATE_LIMIT_WRITE_MAX > 0
      ? app.rateLimit({
          max: config.RATE_LIMIT_WRITE_MAX,
          timeWindow,
          groupId: 'token-writes',
          // The token prefix identifies the token without a database lookup.
          keyGenerator: (req) => {
            const m = /^Bearer\s+(shu?)_([a-z2-7]{8})_/i.exec(
              String(req.headers.authorization ?? ''),
            );
            return m ? `token:${m[1]!.toLowerCase()}:${m[2]!.toLowerCase()}` : `ip:${req.ip}`;
          },
          errorResponseBuilder: limited('write requests with this token'),
        })
      : null;
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url;
    if (
      authLimit &&
      path.startsWith('/auth/') &&
      !path.startsWith('/auth/me') &&
      !path.startsWith('/auth/config')
    ) {
      return authLimit.call(app, req, reply);
    }
    if (
      writeLimit &&
      path.startsWith('/api/') &&
      !SAFE.has(req.method) &&
      /^Bearer\s/i.test(String(req.headers.authorization ?? ''))
    ) {
      return writeLimit.call(app, req, reply);
    }
  });
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Error codes that mean an authorization was refused (security event `authz.denied`). */
const DENIED = new Set(['FORBIDDEN', 'SCOPE_INSUFFICIENT', 'HUMAN_APPROVAL_REQUIRED']);

export async function buildApp(
  config: Config,
  db: Db,
  opts: AppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: loggerOptions(config, opts.logStream),
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
  });
  configureIntegrations({
    secretKey: config.WEBHOOK_SECRET_KEY,
    allowPrivate: config.WEBHOOK_ALLOW_PRIVATE,
  });
  // TOTP secrets at rest: MFA_SECRET_KEY, else derived from SESSION_SECRET (REQ-1.33).
  configureMfa({
    secretKey: config.MFA_SECRET_KEY ?? config.SESSION_SECRET,
    publicUrl: config.PUBLIC_URL,
  });
  // Password policy (REQ-1.34): context words and the optional breach check (fails open).
  configurePasswordPolicy({
    contextWords: config.PASSWORD_CONTEXT_WORDS,
    breachCheck: config.PASSWORD_BREACH_CHECK,
    ...(opts.passwordFetch && { fetch: opts.passwordFetch }),
    onBreachCheckError: ({ reason }) =>
      app.log.warn(
        { event: 'password.breach_check_failed', reason },
        'password breach check unavailable; accepted without it',
      ),
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  // JSON: an empty body (payload-less POSTs) counts as {}; everything else uses Fastify's
  // safe default parser (prototype-poisoning protection).
  const defaultJson = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim() === '') return done(null, {});
    defaultJson(req, text, done);
  });
  app.addContentTypeParser(
    ['text/markdown', 'text/x-markdown'],
    { parseAs: 'string' },
    (_req, body, done) => done(null, body),
  );

  await registerSecurity(app, config);

  // SESSION_SECRET signs the OIDC state cookie (random per process outside production).
  await app.register(fastifyCookie, { secret: config.SESSION_SECRET });
  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'SpecHub API',
        version: '1',
        description:
          'REST API of SpecHub. Errors are RFC 9457 problem documents with `code` and `hint`. ' +
          'Writes use optimistic locking: send `If-Match: "<version>"` from the ETag of the last read.',
      },
      components: {
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: 'spechub_session' },
          bearer: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'sh_<prefix>_<secret> | shu_<prefix>_<secret>',
            description:
              'Agent token `sh_…` (created by a project or workspace admin) or personal API key `shu_…` (acts as its human, ADR-25). Takes precedence over the session cookie; bearer requests need no X-Requested-With header.',
          },
        },
      },
      security: [{ session: [] }, { bearer: [] }],
    },
    transform: jsonSchemaTransform,
  });

  // Every /api/v1 route documents its problem responses (ADR-16).
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/v1/') || !route.schema || route.schema.hide) return;
    route.schema.response = {
      ...(route.schema.response as Record<string, unknown> | undefined),
      '4XX': problemResponse,
      '5XX': problemResponse,
    };
  });

  app.setErrorHandler((err, req, reply) => {
    // Security event (REQ-1.37): a refused authorization.
    if (err instanceof DomainError && DENIED.has(err.code)) {
      securityEvent(req, 'authz.denied', {
        actor: actorRef(req.auth?.actor),
        permission: err.permission ?? null,
        object: `${req.method} ${pathOf(req)}`,
        code: err.code,
      });
    }
    let p;
    try {
      p = toProblem(err, req);
    } catch (mappingError) {
      req.log.error({ err, mappingError }, 'error mapping failed');
      p = problem(
        500,
        'INTERNAL',
        'An unexpected error occurred. Quote the request id when reporting it.',
      );
    }
    return sendProblem(req, reply, p);
  });
  // Payload-less POSTs may arrive without any body; treat them like the UI's `{}`.
  app.addHook('preValidation', async (req) => {
    if (req.method === 'POST' && (req.body === undefined || req.body === null)) req.body = {};
  });
  registerAuthHook(app, config, db, { resolvers: opts.authResolvers ?? [] });

  const r = app.withTypeProvider<ZodTypeProvider>();
  r.get(
    '/health',
    { schema: { tags: ['ops'], summary: 'Liveness (no dependencies)' } },
    async () => ({ status: 'ok' }),
  );
  r.get(
    '/ready',
    { schema: { tags: ['ops'], summary: 'Readiness: database reachable, migrations applied' } },
    async (req, reply) => {
      if (await isReady(db)) return { status: 'ready' };
      return sendProblem(
        req,
        reply,
        problem(503, 'NOT_READY', 'Database unreachable or migrations pending.'),
      );
    },
  );
  r.get('/api/v1/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  registerAuthRoutes(app, config, db, {
    onDevLogin: async (userId) => {
      try {
        await grantSampleAccess(db, userId);
      } catch (err) {
        app.log.warn(
          { code: (err as { code?: string }).code },
          'sample project access not granted',
        );
      }
    },
  });
  registerApiRoutes(app, db);
  registerAccountRoutes(app, config, db);
  registerMfaRoutes(app, config, db);
  registerSessionRoutes(app, db);

  // Static web UI with SPA fallback. API/auth paths never fall back to index.html.
  const webDist = resolve(config.WEB_DIST ?? DEFAULT_WEB_DIST);
  const hasWeb = existsSync(resolve(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      index: false,
      maxAge: '1h',
    });
  } else {
    app.log.warn({ webDist }, 'web UI not built; only the API is served');
  }
  const isApiPath = (url: string) =>
    /^\/(api|auth)(\/|$)/.test(url) || url === '/health' || url === '/ready';
  app.setNotFoundHandler(async (req, reply) => {
    const path = req.url.split('?')[0] ?? '/';
    if (hasWeb && (req.method === 'GET' || req.method === 'HEAD') && !isApiPath(path)) {
      // Missing build assets are real 404s; every other path is a client-side route.
      if (path.startsWith('/assets/')) {
        return sendProblem(req, reply, problem(404, 'NOT_FOUND', `${path} not found`));
      }
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html', { maxAge: 0 });
    }
    return sendProblem(req, reply, problem(404, 'NOT_FOUND', `No route for ${req.method} ${path}`));
  });

  return app;
}
