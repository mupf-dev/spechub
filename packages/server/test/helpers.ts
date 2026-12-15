import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { createDb, loadConfig, type Config } from '@spechub/core';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, inject } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export const db = createDb(inject('databaseUrl'), 4);
afterAll(async () => {
  await db.destroy();
});

export const uid = () => randomBytes(4).toString('hex');
export const projectKey = () => `S${randomBytes(5).toString('hex').toUpperCase()}`;

export function testConfig(env: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    DEV_LOGIN: 'true',
    LOG_LEVEL: 'info',
    WEB_DIST: '/nonexistent-web-dist',
    // Rate limits are tested explicitly (webhooks.test.ts); suites log in many users quickly.
    RATE_LIMIT_AUTH_MAX: '0',
    RATE_LIMIT_WRITE_MAX: '0',
    // The key the migration and the other test processes use (vitest.config.ts).
    PERSONAL_DATA_KEY: process.env.PERSONAL_DATA_KEY ?? '',
    RATE_LIMIT_READ_MAX: '0',
    RATE_LIMIT_EXPENSIVE_MAX: '0',
    ...env,
  });
}

/** Captures every log line the app writes. */
export class LogCapture extends Writable {
  lines: string[] = [];
  override _write(chunk: Buffer, _enc: string, cb: () => void) {
    this.lines.push(chunk.toString());
    cb();
  }
  get text() {
    return this.lines.join('');
  }
}

export async function makeApp(env: Record<string, string> = {}, opts: AppOptions = {}) {
  const logs = new LogCapture();
  const app = await buildApp(testConfig(env), db, { logStream: logs, ...opts });
  await app.ready();
  return { app, logs };
}

export type Session = {
  cookie: string;
  token: string;
  id: string;
  email: string;
  displayName: string;
};

export async function devLogin(app: FastifyInstance, name: string): Promise<Session> {
  const email = `${name.toLowerCase()}-${uid()}@example.test`;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub' },
    payload: { email, displayName: name },
  });
  if (res.statusCode !== 200) throw new Error(`dev login failed: ${res.statusCode} ${res.body}`);
  const c = res.cookies.find((x) => x.name === 'spechub_session');
  if (!c) throw new Error('no session cookie');
  return {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email,
    displayName: name,
  };
}

type CallOptions = {
  body?: unknown;
  text?: string;
  ifMatch?: number | string;
  headers?: Record<string, string>;
  csrf?: boolean;
};

/** Calls the API like the web UI does (JSON body, X-Requested-With on writes). */
export function call(
  app: FastifyInstance,
  s: Session | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  o: CallOptions = {},
): Promise<LightMyRequestResponse> {
  const headers: Record<string, string> = { accept: 'application/json', ...o.headers };
  if (s) headers.cookie = s.cookie;
  if (method !== 'GET' && o.csrf !== false) headers['x-requested-with'] = 'spechub';
  if (o.ifMatch !== undefined)
    headers['if-match'] = typeof o.ifMatch === 'number' ? `"${o.ifMatch}"` : o.ifMatch;
  const req: InjectOptions = { method, url, headers };
  if (o.text !== undefined) {
    headers['content-type'] = 'text/markdown; charset=utf-8';
    req.payload = o.text;
  } else if (method !== 'GET' && method !== 'DELETE') {
    headers['content-type'] = 'application/json';
    req.payload = JSON.stringify(o.body ?? {});
  }
  return app.inject(req);
}

export type TestAgent = {
  id: string;
  token: string;
  tokenId: string;
  headers: { authorization: string };
};

/** Creates an agent with a scope in the project (as project admin) and a 30-day token. */
export async function createTestAgent(
  app: FastifyInstance,
  admin: Session,
  key: string,
  scope: 'read' | 'propose',
  name = 'claude',
): Promise<TestAgent> {
  const a = await call(app, admin, 'POST', '/api/v1/agents', {
    body: { name, project: key, scope },
  });
  if (a.statusCode !== 201) throw new Error(`agent create failed: ${a.statusCode} ${a.body}`);
  const id = a.json().id as string;
  const t = await call(app, admin, 'POST', `/api/v1/agents/${id}/tokens`, {
    body: { name: 'test', expiresInDays: 30 },
  });
  if (t.statusCode !== 201) throw new Error(`token create failed: ${t.statusCode} ${t.body}`);
  const token = t.json().token as string;
  return { id, token, tokenId: t.json().id, headers: { authorization: `Bearer ${token}` } };
}

export function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  const body = res.json();
  if (res.statusCode !== status || body.code !== code) {
    throw new Error(`expected ${status} ${code}, got ${res.statusCode} ${res.body}`);
  }
  if (!String(res.headers['content-type']).startsWith('application/problem+json')) {
    throw new Error(`expected problem+json, got ${res.headers['content-type']}`);
  }
  for (const k of ['type', 'title', 'status', 'detail', 'code']) {
    if (!(k in body)) throw new Error(`problem lacks ${k}: ${res.body}`);
  }
  return body as {
    type: string;
    title: string;
    status: number;
    detail: string;
    code: string;
    hint?: string;
    requestId: string;
  };
}
