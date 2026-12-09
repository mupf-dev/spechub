import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifySwagger from '@fastify/swagger';
import { isReady, type Config, type Db } from '@spechub/core';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { registerAuthHook, registerAuthRoutes, type AuthResolver } from './auth.ts';
import { problem, sendProblem, toProblem } from './problem.ts';
import { problemResponse } from './responses.ts';
import { registerApiRoutes } from './routes.ts';
import { grantSampleAccess } from './seed.ts';

export const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

export type AppOptions = {
  /** Destination of the JSON log lines (default stdout). Tests capture it. */
  logStream?: NodeJS.WritableStream | { write(msg: string): void };
  /** Extra auth resolvers, tried before agent bearer tokens and session cookies. */
  authResolvers?: AuthResolver[];
};

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Log options: JSON, no bodies, secrets redacted, query strings of the OIDC callback dropped. */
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
      ],
      censor: '[redacted]',
    },
    serializers: {
      req(req: { method: string; url: string; headers: Record<string, unknown>; ip?: string }) {
        const url = req.url.startsWith('/auth/callback') ? req.url.split('?')[0] : req.url;
        return { method: req.method, url, remoteAddress: req.ip, headers: req.headers };
      },
    },
  };
}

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
            bearerFormat: 'sh_<prefix>_<secret>',
            description:
              'Agent token (created by a project or workspace admin). Takes precedence over the session cookie; bearer requests need no X-Requested-With header.',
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
