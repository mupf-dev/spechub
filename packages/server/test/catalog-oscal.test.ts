import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, devLogin, expectProblem, makeApp, uid, type Session } from './helpers.ts';

/** REST for OSCAL import/export, templates and update sources (REQ-2.7–2.9). */
let app: FastifyInstance;
let admin: Session;
let cm: Session;
let cm2: Session;
let member: Session;
const adminEmail = `oscaladmin-${uid()}@example.test`;
const newKey = () => `O${randomBytes(4).toString('hex').toUpperCase()}`;

const fixture = (name: string) =>
  new URL(`../../core/test/fixtures/oscal/${name}`, import.meta.url);
const small = JSON.parse(readFileSync(fixture('small-catalog.json'), 'utf8')) as {
  catalog: { metadata: Record<string, unknown> };
};

async function loginAdmin(): Promise<Session> {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/dev-login',
    headers: { 'x-requested-with': 'spechub', 'content-type': 'application/json' },
    payload: JSON.stringify({ email: adminEmail, displayName: 'Oscal Admin' }),
  });
  const c = res.cookies.find((x) => x.name === 'spechub_session')!;
  expect(res.json().isWorkspaceAdmin).toBe(true);
  return {
    cookie: `spechub_session=${c.value}`,
    token: c.value,
    id: res.json().id,
    email: adminEmail,
    displayName: 'Oscal Admin',
  };
}

let server: Server;
let served = '';
let base = '';

beforeAll(async () => {
  ({ app } = await makeApp({ BOOTSTRAP_ADMIN_EMAIL: adminEmail, WEBHOOK_ALLOW_PRIVATE: 'true' }));
  admin = await loginAdmin();
  cm = await devLogin(app, 'Clara');
  cm2 = await devLogin(app, 'Conny');
  member = await devLogin(app, 'Mia');
  for (const s of [cm, cm2]) {
    await call(app, admin, 'PUT', `/api/v1/workspace/roles/${s.id}/compliance_manager`);
  }
  const settings = await call(app, member, 'GET', '/api/v1/workspace/settings');
  await call(app, admin, 'PATCH', '/api/v1/workspace/settings', {
    body: { catalogApprovalMode: 'team', catalogChatDecisions: 'confirm' },
    ifMatch: settings.headers.etag as string,
  });
  server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(served);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => server.close(resolve));
});

async function approve(key: string, n: number) {
  const r = await call(app, cm, 'GET', `/api/v1/catalogs/${key}/revisions/${n}?content=false`);
  const s = await call(app, cm, 'POST', `/api/v1/catalogs/${key}/revisions/${n}/submit`, {
    ifMatch: r.headers.etag as string,
  });
  const a = await call(app, cm2, 'POST', `/api/v1/catalogs/${key}/revisions/${n}/approve`, {
    ifMatch: s.headers.etag as string,
  });
  expect(a.statusCode).toBe(200);
}

describe('OSCAL REST (REQ-2.7)', () => {
  it('previews and imports a large OSCAL upload, exports it again as OSCAL and Markdown', async () => {
    const nist = gunzipSync(readFileSync(fixture('nist-sp800-53-rev5-catalog.json.gz'))).toString(
      'utf8',
    );
    const key = newKey();
    expectProblem(
      await call(app, member, 'POST', '/api/v1/catalogs/import', {
        body: { catalog: key, oscal: small },
      }),
      403,
      'FORBIDDEN',
    );
    const preview = await call(app, cm, 'POST', '/api/v1/catalogs/import/preview', {
      body: { catalog: key, oscal: nist },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      catalog: key,
      exists: false,
      oscalVersion: '1.2.3',
      counts: { groups: 20, controls: 1196, withdrawn: 182 },
    });
    const res = await call(app, cm, 'POST', '/api/v1/catalogs/import', {
      body: { catalog: key, oscal: nist, source: { licence: 'Public domain (US Government)' } },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      catalog: key,
      number: 1,
      status: 'draft',
      counts: { controls: 1196 },
      controls: [],
    });
    const out = await call(app, member, 'GET', `/api/v1/catalogs/${key}/revisions/latest/export`);
    expect(out.statusCode).toBe(200);
    expect(out.headers['content-type']).toContain('application/json');
    expect(out.headers['content-disposition']).toBe(`attachment; filename="${key}-r1.oscal.json"`);
    const doc = out.json() as { catalog: { metadata: Record<string, unknown>; groups: unknown[] } };
    expect(doc.catalog.metadata['oscal-version']).toBe('1.2.3');
    expect(doc.catalog.groups).toHaveLength(20);
    expect(doc.catalog.metadata.props).toContainEqual({
      name: 'source-licence',
      ns: 'urn:spechub:oscal',
      value: 'Public domain (US Government)',
    });
    const md = await call(
      app,
      member,
      'GET',
      `/api/v1/catalogs/${key}/revisions/1/export?format=markdown`,
    );
    expect(md.headers['content-type']).toContain('text/markdown');
    expect(md.body).toContain('AC-1 Policy and Procedures');
    expectProblem(
      await call(app, member, 'GET', `/api/v1/catalogs/${key}/revisions/approved/export`),
      404,
      'NOT_FOUND',
    );
    const bad = structuredClone(small);
    bad.catalog.metadata['oscal-version'] = '2.0.0';
    expectProblem(
      await call(app, cm, 'POST', '/api/v1/catalogs/import', { body: { oscal: bad } }),
      400,
      'VALIDATION_FAILED',
    );
  }, 60_000);

  it('lists templates with licence notices and installs one as a draft', async () => {
    const list = await call(app, member, 'GET', '/api/v1/catalogs/templates');
    expect(list.statusCode).toBe(200);
    const items = list.json().items as {
      key: string;
      source: { licence: string };
      notice: string;
    }[];
    expect(items.map((t) => t.key)).toEqual(
      expect.arrayContaining(['BSIGSPP', 'EUAIACT', 'EUAIACTDE', 'NIST80053']),
    );
    expect(items.map((t) => t.key)).toEqual(
      expect.arrayContaining(['BFSG', 'BFSGV', 'BITV20', 'OWASPSCP', 'WCAG22']),
    );
    expect(items.map((t) => t.key)).toEqual(
      expect.arrayContaining(['BSIG2025', 'CRA', 'GDPR', 'NIS2', 'NISTCSF2', 'OWASPASVS']),
    );
    expect(items.every((t) => t.source.licence !== '' && t.notice !== '')).toBe(true);
    const key = newKey();
    expectProblem(
      await call(app, member, 'POST', `/api/v1/catalogs/templates/EUAIACT/install`, {
        body: { catalog: key },
      }),
      403,
      'FORBIDDEN',
    );
    const inst = await call(app, cm, 'POST', `/api/v1/catalogs/templates/EUAIACT/install`, {
      body: { catalog: key },
    });
    expect(inst.statusCode).toBe(201);
    expect(inst.json()).toMatchObject({ catalog: key, number: 1, status: 'draft' });
    const c = await call(
      app,
      member,
      'GET',
      `/api/v1/catalogs/${key}/controls/${encodeURIComponent('Art.13')}?revision=latest`,
    );
    expect(c.json().control.title).toBe('Transparency and provision of information to deployers');
    expectProblem(
      await call(app, cm, 'POST', '/api/v1/catalogs/templates/ISO27001/install'),
      404,
      'NOT_FOUND',
    );
  });

  it('AC-2.8.1 over REST: update source, check now, one draft with diff', async () => {
    const key = newKey();
    const imp = await call(app, cm, 'POST', '/api/v1/catalogs/import', {
      body: { catalog: key, oscal: small },
    });
    expect(imp.statusCode).toBe(201);
    await approve(key, 1);
    const put = await call(app, cm, 'PUT', `/api/v1/catalogs/${key}/update-source`, {
      body: { url: `${base}/catalog.json`, interval: 'daily' },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ kind: 'url', interval: 'daily', lastCheckedAt: null });
    expectProblem(
      await call(app, member, 'POST', `/api/v1/catalogs/${key}/update-source/check`),
      403,
      'FORBIDDEN',
    );
    const next = structuredClone(small);
    next.catalog.metadata.version = '2.0';
    served = JSON.stringify(next);
    const check = await call(app, cm, 'POST', `/api/v1/catalogs/${key}/update-source/check`);
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({ changed: true, revision: 2, catalog: key });
    const again = await call(app, cm, 'POST', `/api/v1/catalogs/${key}/update-source/check`);
    expect(again.json()).toMatchObject({ changed: false, status: 'unchanged' });
    const cat = await call(app, member, 'GET', `/api/v1/catalogs/${key}`);
    expect(cat.json().updateSource).toMatchObject({ lastStatus: 'unchanged' });
    expect(cat.json().revisions.map((r: { status: string }) => r.status)).toEqual([
      'approved',
      'draft',
    ]);
    const del = await call(app, cm, 'DELETE', `/api/v1/catalogs/${key}/update-source`);
    expect(del.statusCode).toBe(204);
    expect((await call(app, member, 'GET', `/api/v1/catalogs/${key}`)).json().updateSource).toBe(
      null,
    );
  });

  it('documents the routes in OpenAPI', async () => {
    const doc = (await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json() as {
      paths: Record<string, Record<string, unknown>>;
    };
    for (const [path, method] of [
      ['/api/v1/catalogs/import', 'post'],
      ['/api/v1/catalogs/import/preview', 'post'],
      ['/api/v1/catalogs/templates', 'get'],
      ['/api/v1/catalogs/templates/{template}/install', 'post'],
      ['/api/v1/catalogs/{catalog}/revisions/{n}/export', 'get'],
      ['/api/v1/catalogs/{catalog}/update-source', 'put'],
      ['/api/v1/catalogs/{catalog}/update-source', 'delete'],
      ['/api/v1/catalogs/{catalog}/update-source/check', 'post'],
      ['/api/v1/projects/{key}/compliance/soa', 'get'],
    ] as const) {
      expect(doc.paths[path]?.[method], `${method} ${path}`).toBeDefined();
    }
  });

  it('AC-2.17.1 over REST: the OSCAL SoA contains every subscribed control with its status', async () => {
    const key = `S${randomBytes(4).toString('hex').toUpperCase()}`;
    const p = await call(app, cm, 'POST', '/api/v1/projects', {
      body: { key, name: `Project ${key}` },
    });
    expect(p.statusCode).toBe(201);
    const cat = `A${randomBytes(4).toString('hex').toUpperCase()}`;
    const c = await call(app, cm, 'POST', '/api/v1/catalogs', { body: { key: cat, title: 'AI' } });
    expect(c.statusCode).toBe(201);
    await call(app, cm, 'POST', `/api/v1/catalogs/${cat}/revisions`, {
      body: {
        document: {
          controls: [
            { id: 'Art.13', title: 'Transparency' },
            { id: 'Art.5', title: 'Prohibited practices' },
            { id: 'Art.15', title: 'Robustness' },
          ],
        },
      },
    });
    await call(app, cm, 'POST', `/api/v1/catalogs/${cat}/revisions/1/submit`, { ifMatch: 1 });
    const ap = await call(app, cm2, 'POST', `/api/v1/catalogs/${cat}/revisions/1/approve`, {
      ifMatch: 2,
    });
    expect(ap.statusCode).toBe(200);
    const base = `/api/v1/projects/${key}`;
    const sub = await call(app, cm, 'POST', `${base}/subscriptions`, {
      body: { catalog: cat, revision: 1 },
    });
    expect(sub.statusCode).toBe(201);
    const deadline = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    const decisions: [string, unknown][] = [
      ['Art.13', { status: 'applicable', scope: 'project' }],
      ['Art.5', { status: 'not_applicable', justification: 'No prohibited practices.' }],
      [
        'Art.15',
        {
          status: 'deviation',
          justification: 'Tests follow.',
          deviation: { owner: cm.id, deadline },
        },
      ],
    ];
    for (const [id, body] of decisions) {
      const r = await call(app, cm, 'PUT', `${base}/controls/${cat}/${id}/applicability`, { body });
      expect(r.statusCode).toBe(200);
    }
    const res = await call(app, cm, 'GET', `${base}/compliance/soa?format=oscal`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['content-disposition']).toMatch(/\.oscal\.json"$/);
    const reqs = res.json()['component-definition'].components[0]['control-implementations'][0][
      'implemented-requirements'
    ] as { 'control-id': string; props: { name: string; value: string }[] }[];
    expect(
      reqs.map((r) => [r['control-id'], r.props.find((x) => x.name === 'applicability')?.value]),
    ).toEqual([
      ['Art.13', 'applicable'],
      ['Art.5', 'not-applicable'],
      ['Art.15', 'deviation'],
    ]);
    // Schema validation of the same export: core test "AC-2.17.1 through the database".
    const csv = await call(app, cm, 'GET', `${base}/compliance/soa?format=csv`);
    expect(csv.body.trimEnd().split('\r\n')).toHaveLength(4);
  });
});
