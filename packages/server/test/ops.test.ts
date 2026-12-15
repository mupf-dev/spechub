import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb } from '@spechub/core';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { expectProblem, LogCapture, makeApp, testConfig } from './helpers.ts';

describe('operations endpoints', () => {
  it('/health answers without touching the database', async () => {
    const broken = createDb('postgres://nobody:nothing@127.0.0.1:1/none', 1);
    const app = await buildApp(testConfig(), broken, { logStream: new LogCapture() });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    const ready = await app.inject({ method: 'GET', url: '/ready' });
    expectProblem(ready, 503, 'NOT_READY');
    await app.close();
    await broken.destroy();
  });

  it('/ready reports a migrated, reachable database', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready' });
    await app.close();
  });

  it('unknown API routes yield a problem document with request id', async () => {
    const { app } = await makeApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/nope',
      headers: { 'x-request-id': 'req-123' },
    });
    const p = expectProblem(res, 404, 'NOT_FOUND');
    expect(p.requestId).toBe('req-123');
    expect(res.headers['x-request-id']).toBe('req-123');
    await app.close();
  });
});

describe('OpenAPI (AC-1.19.2)', () => {
  // Every /api/v1 route of docs/contracts/phase1.md.
  const contract: [string, string][] = [
    ['get', '/api/v1/users'],
    ['get', '/api/v1/projects'],
    ['post', '/api/v1/projects'],
    ['get', '/api/v1/projects/{key}'],
    ['patch', '/api/v1/projects/{key}'],
    ['get', '/api/v1/projects/{key}/members'],
    ['put', '/api/v1/projects/{key}/members/{userId}'],
    ['delete', '/api/v1/projects/{key}/members/{userId}'],
    ['get', '/api/v1/projects/{key}/specs'],
    ['post', '/api/v1/projects/{key}/specs'],
    ['post', '/api/v1/projects/{key}/specs/import'],
    ['get', '/api/v1/projects/{key}/specs/{spec}'],
    ['patch', '/api/v1/projects/{key}/specs/{spec}'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/archive'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/revisions'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}'],
    ['put', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/submit'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/withdraw'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/approve'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/reject'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/diff'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/export'],
    // docs/contracts/phase2.md
    ['get', '/api/v1/projects/{key}/decisions'],
    ['post', '/api/v1/projects/{key}/decisions'],
    ['post', '/api/v1/projects/{key}/decisions/import'],
    ['get', '/api/v1/projects/{key}/decisions/{adr}'],
    ['put', '/api/v1/projects/{key}/decisions/{adr}'],
    ['post', '/api/v1/projects/{key}/decisions/{adr}/accept'],
    ['post', '/api/v1/projects/{key}/decisions/{adr}/reject'],
    ['put', '/api/v1/projects/{key}/decisions/{adr}/links'],
    ['get', '/api/v1/projects/{key}/decisions/{adr}/export'],
    ['get', '/api/v1/projects/{key}/requirements/{req}/trace'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/trace'],
    // docs/ux/traceability-ux.md (B2)
    ['get', '/api/v1/projects/{key}/decisions/{adr}/trace'],
    ['get', '/api/v1/search'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/external-refs'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/external-refs'],
    ['delete', '/api/v1/projects/{key}/external-refs/{id}'],
    // docs/contracts/phase3.md
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/review'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/review'],
    ['get', '/api/v1/me/reviews'],
    // REQ-1.31 inbox
    ['get', '/api/v1/me/inbox'],
    ['get', '/api/v1/me/inbox/count'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/comments'],
    ['post', '/api/v1/projects/{key}/specs/{spec}/revisions/{n}/comments'],
    ['patch', '/api/v1/projects/{key}/comments/{id}'],
    ['post', '/api/v1/projects/{key}/comment-threads/{id}/resolve'],
    ['get', '/api/v1/projects/{key}/questions'],
    ['post', '/api/v1/projects/{key}/questions'],
    ['post', '/api/v1/projects/{key}/questions/{id}/answer'],
    ['post', '/api/v1/projects/{key}/questions/{id}/reopen'],
    ['post', '/api/v1/projects/{key}/questions/{id}/decision'],
    ['post', '/api/v1/projects/{key}/questions/{id}/draft'],
    ['get', '/api/v1/projects/{key}/audit'],
    ['get', '/api/v1/projects/{key}/audit/export'],
    ['get', '/api/v1/projects/{key}/history/{objectType}/{objectId}'],
    ['get', '/api/v1/audit/verify'],
    // docs/contracts/phase4.md
    ['get', '/api/v1/projects/{key}/plans'],
    ['post', '/api/v1/projects/{key}/plans'],
    ['get', '/api/v1/projects/{key}/plans/{plan}'],
    ['patch', '/api/v1/projects/{key}/plans/{plan}'],
    ['post', '/api/v1/projects/{key}/plans/{plan}/rebase'],
    ['post', '/api/v1/projects/{key}/plans/{plan}/tasks'],
    ['get', '/api/v1/projects/{key}/tasks'],
    ['get', '/api/v1/projects/{key}/tasks/{task}'],
    ['patch', '/api/v1/projects/{key}/tasks/{task}'],
    ['delete', '/api/v1/projects/{key}/tasks/{task}'],
    ['post', '/api/v1/projects/{key}/tasks/{task}/claim'],
    ['post', '/api/v1/projects/{key}/tasks/{task}/evidence'],
    ['delete', '/api/v1/projects/{key}/tasks/{task}/evidence/{id}'],
    ['post', '/api/v1/projects/{key}/tasks/{task}/rebase'],
    ['get', '/api/v1/projects/{key}/tasks/{task}/trace'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/coverage'],
    ['get', '/api/v1/projects/{key}/tasks/{task}/external-refs'],
    ['post', '/api/v1/projects/{key}/tasks/{task}/external-refs'],
    // Phase 5
    ['get', '/api/v1/me'],
    ['get', '/api/v1/agents'],
    ['post', '/api/v1/agents'],
    ['get', '/api/v1/agents/{id}'],
    ['patch', '/api/v1/agents/{id}'],
    ['delete', '/api/v1/agents/{id}'],
    ['put', '/api/v1/projects/{key}/agents/{id}/scope'],
    ['delete', '/api/v1/projects/{key}/agents/{id}/scope'],
    ['get', '/api/v1/agents/{id}/tokens'],
    ['post', '/api/v1/agents/{id}/tokens'],
    ['post', '/api/v1/agents/{id}/tokens/{tokenId}/revoke'],
    ['get', '/api/v1/projects/{key}/tasks/{task}/context'],
    ['get', '/api/v1/projects/{key}/specs/{spec}/context'],
    // Phase 6
    ['get', '/api/v1/projects/{key}/webhooks'],
    ['post', '/api/v1/projects/{key}/webhooks'],
    ['get', '/api/v1/projects/{key}/webhooks/{id}'],
    ['patch', '/api/v1/projects/{key}/webhooks/{id}'],
    ['delete', '/api/v1/projects/{key}/webhooks/{id}'],
    ['post', '/api/v1/projects/{key}/webhooks/{id}/rotate-secret'],
    ['post', '/api/v1/projects/{key}/webhooks/{id}/ping'],
    ['get', '/api/v1/projects/{key}/webhooks/{id}/deliveries'],
    ['post', '/api/v1/projects/{key}/webhooks/{id}/deliveries/{deliveryId}/redeliver'],
    // Chat decisions (REQ-1.29, ADR-21)
    ['post', '/api/v1/projects/{key}/chat-decisions'],
    ['get', '/api/v1/chat-decisions'],
    ['post', '/api/v1/chat-decisions/batch-confirm'],
    ['post', '/api/v1/chat-decisions/{id}/confirm'],
    ['post', '/api/v1/chat-decisions/{id}/discard'],
    ['get', '/api/v1/mandates'],
    ['post', '/api/v1/projects/{key}/mandates'],
    ['delete', '/api/v1/projects/{key}/mandates/{id}'],
    // Local accounts and user management (ADR-25, docs/contracts/accounts.md)
    ['get', '/api/v1/admin/users'],
    ['post', '/api/v1/admin/users'],
    ['patch', '/api/v1/admin/users/{id}'],
    ['post', '/api/v1/admin/users/{id}/password-link'],
    ['post', '/api/v1/me/password'],
    ['post', '/api/v1/me/sessions/end-others'],
    ['get', '/api/v1/me/api-keys'],
    ['post', '/api/v1/me/api-keys'],
    ['post', '/api/v1/me/api-keys/{keyId}/revoke'],
    ['get', '/api/v1/admin/users/{id}/api-keys'],
    ['post', '/api/v1/admin/users/{id}/api-keys/{keyId}/revoke'],
    // Correction and erasure of personal data (REQ-1.38, ADR-26)
    ['patch', '/api/v1/me'],
    ['post', '/api/v1/admin/users/{id}/erase'],
    // Second factor (REQ-1.33)
    ['get', '/api/v1/me/mfa'],
    ['post', '/api/v1/me/mfa/totp'],
    ['post', '/api/v1/me/mfa/totp/confirm'],
    ['delete', '/api/v1/me/mfa/totp'],
    ['post', '/api/v1/me/mfa/passkeys/options'],
    ['post', '/api/v1/me/mfa/passkeys'],
    ['delete', '/api/v1/me/mfa/passkeys/{passkeyId}'],
    ['post', '/api/v1/me/mfa/recovery-codes'],
    ['post', '/api/v1/admin/users/{id}/mfa/reset'],
    // Session management (REQ-1.37)
    ['get', '/api/v1/me/sessions'],
    ['post', '/api/v1/me/sessions/{sessionId}/end'],
    ['post', '/api/v1/admin/users/{id}/sessions/end'],
    ['post', '/api/v1/admin/sessions/end-all'],
    // Phase 7, catalogs (docs/contracts/phase7.md, milestone 1)
    ['get', '/api/v1/workspace/settings'],
    ['patch', '/api/v1/workspace/settings'],
    ['get', '/api/v1/workspace/roles'],
    ['put', '/api/v1/workspace/roles/{userId}/compliance_manager'],
    ['delete', '/api/v1/workspace/roles/{userId}/compliance_manager'],
    ['get', '/api/v1/catalogs'],
    ['post', '/api/v1/catalogs'],
    ['get', '/api/v1/catalogs/{catalog}'],
    ['patch', '/api/v1/catalogs/{catalog}'],
    ['get', '/api/v1/catalogs/{catalog}/history'],
    ['get', '/api/v1/catalogs/{catalog}/revisions'],
    ['post', '/api/v1/catalogs/{catalog}/revisions'],
    ['get', '/api/v1/catalogs/{catalog}/revisions/{n}'],
    ['patch', '/api/v1/catalogs/{catalog}/revisions/{n}'],
    ['post', '/api/v1/catalogs/{catalog}/revisions/{n}/submit'],
    ['post', '/api/v1/catalogs/{catalog}/revisions/{n}/withdraw'],
    ['post', '/api/v1/catalogs/{catalog}/revisions/{n}/reject'],
    ['post', '/api/v1/catalogs/{catalog}/revisions/{n}/approve'],
    ['get', '/api/v1/catalogs/{catalog}/diff'],
    ['get', '/api/v1/catalogs/{catalog}/controls/{control}'],
    ['get', '/api/v1/catalogs/{catalog}/revisions/{n}/comments'],
    ['post', '/api/v1/catalogs/{catalog}/revisions/{n}/comments'],
    ['patch', '/api/v1/catalogs/{catalog}/comments/{id}'],
    ['post', '/api/v1/catalogs/{catalog}/comment-threads/{id}/resolve'],
    ['put', '/api/v1/agents/{id}/catalog-scope'],
    ['delete', '/api/v1/agents/{id}/catalog-scope'],
    ['post', '/api/v1/chat-decisions'],
    ['post', '/api/v1/mandates'],
    ['delete', '/api/v1/mandates/{id}'],
    // Phase 7, compliance in projects (docs/contracts/phase7.md, milestone 2)
    ['get', '/api/v1/projects/{key}/subscriptions'],
    ['post', '/api/v1/projects/{key}/subscriptions'],
    ['get', '/api/v1/projects/{key}/subscriptions/{catalog}'],
    ['patch', '/api/v1/projects/{key}/subscriptions/{catalog}'],
    ['delete', '/api/v1/projects/{key}/subscriptions/{catalog}'],
    ['post', '/api/v1/projects/{key}/subscriptions/{catalog}/upgrade'],
    ['get', '/api/v1/projects/{key}/controls'],
    ['put', '/api/v1/projects/{key}/controls/{catalog}/{control}/applicability'],
    ['post', '/api/v1/projects/{key}/controls/{catalog}/{control}/confirm'],
    ['post', '/api/v1/projects/{key}/controls/{catalog}/{control}/approve-deviation'],
    ['get', '/api/v1/projects/{key}/mapping-proposals'],
    ['post', '/api/v1/projects/{key}/mapping-proposals'],
    ['post', '/api/v1/projects/{key}/mapping-proposals/{id}/accept'],
    ['post', '/api/v1/projects/{key}/mapping-proposals/{id}/reject'],
    ['post', '/api/v1/projects/{key}/compliance/proposals/accept'],
    ['post', '/api/v1/projects/{key}/compliance/proposals/reject'],
    ['get', '/api/v1/projects/{key}/compliance/coverage'],
    // Phase 7: OSCAL import/export, templates, update sources, SoA OSCAL (agent B2)
    ['post', '/api/v1/catalogs/import'],
    ['post', '/api/v1/catalogs/import/preview'],
    ['get', '/api/v1/catalogs/templates'],
    ['post', '/api/v1/catalogs/templates/{template}/install'],
    ['get', '/api/v1/catalogs/{catalog}/revisions/{n}/export'],
    ['put', '/api/v1/catalogs/{catalog}/update-source'],
    ['delete', '/api/v1/catalogs/{catalog}/update-source'],
    ['post', '/api/v1/catalogs/{catalog}/update-source/check'],
    ['get', '/api/v1/projects/{key}/compliance/soa'],
    // Working agreement (REQ-1.32)
    ['get', '/api/v1/projects/{key}/working-agreement'],
    ['put', '/api/v1/projects/{key}/working-agreement'],
    ['get', '/api/v1/projects/{key}/working-agreement/history'],
    ['get', '/api/v1/workspace/working-agreement'],
    ['put', '/api/v1/workspace/working-agreement'],
    ['get', '/api/v1/workspace/working-agreement/history'],
  ];

  it('documents exactly the /api/v1 routes of the contract, all registered', async () => {
    const routes: string[] = [];
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json() as { openapi: string; paths: Record<string, Record<string, unknown>> };
    expect(doc.openapi).toMatch(/^3\./);
    for (const [method, path] of contract) {
      expect(doc.paths[path]?.[method], `${method.toUpperCase()} ${path}`).toBeDefined();
    }
    // The reverse: every documented /api/v1 operation belongs to the contract.
    for (const [path, ops] of Object.entries(doc.paths)) {
      if (!path.startsWith('/api/v1')) continue;
      for (const m of Object.keys(ops)) routes.push(`${m} ${path}`);
    }
    expect(routes.sort()).toEqual(contract.map(([m, p]) => `${m} ${p}`).sort());
    // Every contract route is registered.
    for (const [method, path] of contract) {
      expect(
        app.hasRoute({
          method: method.toUpperCase() as 'GET',
          url: path.replace(/\{(\w+)\}/g, ':$1'),
        }),
      ).toBe(true);
    }
    // Request schemas are generated from the shared Zod schemas.
    const create = doc.paths['/api/v1/projects']!.post as {
      requestBody?: { content: Record<string, { schema: { properties: object } }> };
    };
    expect(Object.keys(create.requestBody!.content['application/json']!.schema.properties)).toEqual(
      expect.arrayContaining(['key', 'name', 'description']),
    );
    const propose = doc.paths['/api/v1/projects/{key}/decisions']!.post as typeof create;
    expect(
      Object.keys(propose.requestBody!.content['application/json']!.schema.properties),
    ).toEqual(
      expect.arrayContaining(['title', 'scope', 'options', 'decision', 'specs', 'requirements']),
    );
    await app.close();
  });
});

describe('static web UI', () => {
  it('serves files and falls back to index.html for client routes, never for API paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spechub-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>SpecHub</title>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
    const { app } = await makeApp({ WEB_DIST: dir });

    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('<title>SpecHub</title>');

    const deep = await app.inject({ method: 'GET', url: '/projects/ABC/specs/SPEC-1' });
    expect(deep.statusCode).toBe(200);
    expect(deep.headers['content-type']).toContain('text/html');

    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe('console.log(1)');

    expectProblem(await app.inject({ method: 'GET', url: '/assets/missing.js' }), 404, 'NOT_FOUND');
    expectProblem(await app.inject({ method: 'GET', url: '/api/v1/unknown' }), 404, 'NOT_FOUND');
    expectProblem(await app.inject({ method: 'GET', url: '/auth/unknown' }), 404, 'NOT_FOUND');
    await app.close();
  });
});
