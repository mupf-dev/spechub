import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  createAgent,
  createAgentToken,
  createDb,
  createProject,
  upsertOidcUser,
  type HumanActor,
} from '@spechub/core';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMcpHttpServer } from '../src/index.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** Per-token rate limits of the MCP server (REQ-1.36). */

const db = createDb(inject('databaseUrl'), 2);
const key = `R${randomBytes(4).toString('hex').toUpperCase()}`;
const logs: string[] = [];
const server = createMcpHttpServer({
  db,
  log: (level, msg, extra = {}) => logs.push(JSON.stringify({ level, msg, ...extra })),
  rateLimits: { max: 8, expensiveMax: 1, windowMs: 60_000 },
});
let base: string;
let token: string;

beforeAll(async () => {
  const email = `rl-${randomBytes(4).toString('hex')}@example.test`;
  const row = await upsertOidcUser(db, {
    issuer: 'https://issuer.test',
    subject: `rl-${randomBytes(4).toString('hex')}`,
    email,
    displayName: 'RL',
  });
  const alice: HumanActor = {
    kind: 'human',
    userId: row.id,
    displayName: 'RL',
    isWorkspaceAdmin: false,
  };
  await createProject({ db, actor: alice }, { key, name: 'Rate limits' });
  const a = await createAgent({ db, actor: alice }, { name: 'rl', project: key, scope: 'read' });
  token = (await createAgentToken({ db, actor: alice }, a.id, { name: 't', expiresInDays: 1 }))
    .token;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await server.closeMcp();
  await new Promise((r) => server.close(r));
  await db.destroy();
});

describe('REQ-1.36: MCP rate limits per agent token', () => {
  it('expensive tools have their own, lower budget; the tool error says RATE_LIMITED', async () => {
    const client = new Client({ name: 'rl-test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const search = async () =>
      (await client.callTool({ name: 'search', arguments: { query: 'x' } })) as {
        isError?: boolean;
        content: { text: string }[];
      };
    expect((await search()).isError).not.toBe(true);
    const second = await search();
    expect(second.isError).toBe(true);
    const err = JSON.parse(second.content.at(-1)!.text).error;
    expect(err).toMatchObject({ code: 'RATE_LIMITED', hint: expect.any(String) });
    expect(err.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(logs.join('\n')).toContain('rate_limit.exceeded');
    await client.close();
  });

  it('requests beyond the per-token limit get 429 with Retry-After', async () => {
    const rpc = () =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
    let res: Response | undefined;
    for (let i = 0; i < 20; i++) {
      res = await rpc();
      if (res.status === 429) break;
      await res.text();
    }
    expect(res!.status).toBe(429);
    expect(Number(res!.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res!.json()).toMatchObject({ code: 'RATE_LIMITED', hint: expect.any(String) });
  });
});
