import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { Ajv, type ValidateFunction } from 'ajv';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HumanActor } from '../src/actor.ts';
import { configureIntegrations } from '../src/integrations/secrets.ts';
import {
  catalogKeyFromTitle,
  checkCatalogUpdate,
  exportCatalog,
  importCatalog,
  installCatalogTemplate,
  listCatalogTemplates,
  previewCatalogImport,
  removeCatalogUpdateSource,
  runCatalogUpdateChecks,
  setCatalogUpdateSource,
  suggestCatalogKey,
} from '../src/services/catalog-oscal.ts';
import {
  approveCatalogRevision,
  createCatalog,
  createCatalogRevision,
  diffCatalogRevisions,
  getCatalog,
  getCatalogRevision,
  getControl,
  submitCatalogRevision,
} from '../src/services/catalogs.ts';
import {
  setWorkspaceRole,
  updateWorkspaceSettings,
  getWorkspaceSettings,
} from '../src/services/workspace.ts';
import { exportSoaOscal } from '../src/services/soa-oscal.ts';
import {
  exportStatementOfApplicability,
  setApplicability,
  subscribe,
} from '../src/services/compliance.ts';
import { approveRevision, createSpec, submitRevision } from '../src/services/specs.ts';
import type { StatementOfApplicability } from '../src/oscal/soa.ts';
import { auditOf, ctx, db, expectCode, makeTeam, makeUser } from './helpers.ts';

/** OSCAL import/export through the database, update sources and templates (REQ-2.7–2.9). */

const require = createRequire(import.meta.url);
const addFormats = require('ajv-formats') as (ajv: Ajv) => Ajv;

const fixture = (name: string) => new URL(`./fixtures/oscal/${name}`, import.meta.url);
const readText = (name: string): string => {
  const raw = readFileSync(fixture(name));
  return (name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
};
const readJson = (name: string): unknown => JSON.parse(readText(name));

function validator(schema: string): ValidateFunction {
  const ajv = new Ajv({ strict: false, allErrors: false });
  addFormats(ajv);
  return ajv.compile(readJson(schema) as object);
}
const validateCatalog = validator('oscal_catalog_schema.json');

function expectSchemaValid(doc: unknown) {
  const ok = validateCatalog(doc);
  expect(ok ? [] : validateCatalog.errors?.slice(0, 5)).toEqual([]);
}

function normalise(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normalise);
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, normalise((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** Normalised catalog without the fields an export may change (AC-2.7.1). */
function comparable(doc: unknown): unknown {
  const copy = structuredClone(doc) as { catalog: Record<string, unknown> };
  delete copy.catalog.uuid;
  const meta = copy.catalog.metadata as Record<string, unknown>;
  delete meta['last-modified'];
  delete meta['oscal-version'];
  return normalise(copy);
}

function firstDiff(a: unknown, b: unknown, path = '$'): string | undefined {
  if (a === b) return undefined;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return `${path}: ${JSON.stringify(a)?.slice(0, 200)} != ${JSON.stringify(b)?.slice(0, 200)}`;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b as object);
  if (ka.join('\u0000') !== kb.join('\u0000')) return `${path}: keys ${ka} != ${kb}`;
  for (const k of ka) {
    const d = firstDiff(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
      `${path}.${k}`,
    );
    if (d) return d;
  }
  return undefined;
}

let admin: HumanActor;
let cm: HumanActor;
let cm2: HumanActor;
let member: HumanActor;
const catalogKey = () => `X${randomBytes(4).toString('hex').toUpperCase()}`;

beforeAll(async () => {
  admin = await makeUser('Wanda', { workspaceAdmin: true });
  [cm, cm2, member] = await Promise.all([makeUser('Clara'), makeUser('Conny'), makeUser('Mia')]);
  await setWorkspaceRole(ctx(admin), cm.userId, 'compliance_manager', true);
  await setWorkspaceRole(ctx(admin), cm2.userId, 'compliance_manager', true);
});

beforeEach(async () => {
  const cur = await getWorkspaceSettings(ctx(admin));
  if (cur.catalogApprovalMode !== 'team' || cur.catalogChatDecisions === 'delegation') {
    await updateWorkspaceSettings(
      ctx(admin),
      { catalogChatDecisions: 'confirm', catalogApprovalMode: 'team', catalogRequiredApprovals: 1 },
      cur.version,
    );
  }
});

/** Submits revision n (author cm) and approves it as cm2. */
async function approve(key: string, n: number) {
  const r = await getCatalogRevision(ctx(cm), key, n, { content: false });
  const s = await submitCatalogRevision(ctx(cm), key, n, r.version);
  await approveCatalogRevision(ctx(cm2), key, n, s.version);
}

async function roundTrip(name: string) {
  const source = readJson(name);
  const key = catalogKey();
  const started = Date.now();
  const rev = await importCatalog(ctx(cm), { catalog: key, oscal: source });
  const importMs = Date.now() - started;
  const out = await exportCatalog(ctx(cm), key, rev.number, 'oscal');
  const exported = JSON.parse(out.body) as { catalog: { metadata: Record<string, unknown> } };
  return { source, key, rev, exported, importMs };
}

describe('OSCAL import and export through the database (REQ-2.7)', () => {
  it('AC-2.7.1: the small catalog round-trips (IDs, titles, groups, statements, passthrough)', async () => {
    const { source, rev, exported, key } = await roundTrip('small-catalog.json');
    expect(rev).toMatchObject({ number: 1, status: 'draft', basedOn: null, groups: [] });
    expect(firstDiff(comparable(exported), comparable(source))).toBeUndefined();
    expect(exported.catalog.metadata['oscal-version']).toBe('1.2.3');
    expectSchemaValid(exported);
    // Group extra (props, parts) and control params are stored per item.
    const full = await getCatalogRevision(ctx(cm), key, 1);
    expect(full.groups.find((g) => g.id === 'org')!.extra).toHaveProperty('parts');
    expect(full.oscalExtra).toHaveProperty('back-matter');
  });

  it('AC-2.7.1: NIST SP 800-53 round-trips, schema-valid, import < 30 s', async () => {
    const { source, rev, exported, key, importMs } = await roundTrip(
      'nist-sp800-53-rev5-catalog.json.gz',
    );
    expect(rev.counts).toEqual({ groups: 20, controls: 1196, withdrawn: 182 });
    expect(importMs).toBeLessThan(30_000);
    expect(firstDiff(comparable(exported), comparable(source))).toBeUndefined();
    expectSchemaValid(exported);
    const ac1 = await getControl(ctx(member), key, 'ac-1', { revision: 1 });
    expect(ac1.control.label).toBe('AC-1');
    expect(ac1.groups).toEqual([{ id: 'ac', title: 'Access Control' }]);
  }, 120_000);

  it('AC-2.7.1: BSI Grundschutz++ round-trips with alt-identifier and props', async () => {
    const { source, rev, exported, key } = await roundTrip(
      'bsi-grundschutzpp-resolved-catalog.json.gz',
    );
    expect(rev.counts).toMatchObject({ groups: 160, controls: 1001 });
    expect(firstDiff(comparable(exported), comparable(source))).toBeUndefined();
    expectSchemaValid(exported);
    const c = await getControl(ctx(cm), key, 'GC.1.1', { revision: 1 });
    expect(c.control.altId).toBeTruthy();
    expect(c.control.props).toContainEqual(
      expect.objectContaining({ name: 'sec_level', value: 'normal-SdT' }),
    );
  }, 120_000);

  it('creates a catalog from the metadata, audits one catalog.imported, adds drafts to existing catalogs', async () => {
    const source = readJson('small-catalog.json');
    const preview = await previewCatalogImport(ctx(cm), { oscal: source });
    expect(preview).toMatchObject({
      title: 'SpecHub Small Test Catalog',
      version: '1.0',
      oscalVersion: '1.1.2',
      exists: false,
    });
    expect(preview.suggestedKey).toMatch(/^SST\d*$/);
    const key = catalogKey();
    const { entries } = await auditOf(() =>
      importCatalog(ctx(cm), {
        catalog: key,
        oscal: JSON.stringify(source),
        source: { licence: 'CC0 1.0', publisher: 'SpecHub tests' },
      }),
    );
    expect(entries.map((e) => [e.action, e.object_id, e.project_id])).toEqual([
      ['catalog.imported', `CATALOG/${key}/r1`, null],
    ]);
    expect(entries[0]!.after).toMatchObject({ catalogCreated: true, oscal: { version: '1.0' } });
    const cat = await getCatalog(ctx(member), key);
    expect(cat).toMatchObject({
      kind: 'external',
      title: 'SpecHub Small Test Catalog',
      source: {
        edition: '1.0',
        publishedAt: '2026-12-01T00:00:00Z',
        licence: 'CC0 1.0',
        publisher: 'SpecHub tests',
      },
    });
    // Into the existing catalog: a new draft based on the approved revision.
    await approve(key, 1);
    const r2 = await importCatalog(ctx(cm), { catalog: key, oscal: source });
    expect(r2).toMatchObject({ number: 2, status: 'draft', basedOn: 1 });
    expect((await previewCatalogImport(ctx(cm), { catalog: key, oscal: source })).exists).toBe(
      true,
    );
  });

  it('only compliance managers import; invalid documents fail with a path', async () => {
    const source = readJson('small-catalog.json');
    await expectCode(importCatalog(ctx(member), { oscal: source }), 'FORBIDDEN');
    await expectCode(previewCatalogImport(ctx(member), { oscal: source }), 'FORBIDDEN');
    const v2 = structuredClone(source) as { catalog: { metadata: Record<string, unknown> } };
    v2.catalog.metadata['oscal-version'] = '2.0.0';
    await expect(importCatalog(ctx(cm), { oscal: v2 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: '$.catalog.metadata.oscal-version' }] },
    });
    await expectCode(importCatalog(ctx(cm), { oscal: '{"profile":{}}' }), 'VALIDATION_FAILED');
  });

  it('derives acronym keys from titles', () => {
    expect(catalogKeyFromTitle('SpecHub Small Test Catalog')).toBe('SST');
    expect(catalogKeyFromTitle('Information Security Management System Controls')).toBe('ISMS');
    expect(catalogKeyFromTitle('Richtlinie für die Sicherheit von Cloud-Diensten')).toBe('RSCD');
    expect(catalogKeyFromTitle('ACME ISMS Policy 2026')).toBe('ACMEISMSP2');
    expect(catalogKeyFromTitle('2026 Hosting rules')).toBe('HR');
    expect(catalogKeyFromTitle('Anwenderkatalog')).toBe('ANWENDERKA');
    expect(catalogKeyFromTitle('Catalog of the Controls')).toBe('CATALOG');
    expect(catalogKeyFromTitle('§ 1')).toBe('CATALOG');
  });

  it('suggests template keys, then known standards, then acronyms', () => {
    const docTitled = (title: string) =>
      ({ metadata: { title }, groups: [], controls: [], extra: {} }) as unknown as Parameters<
        typeof suggestCatalogKey
      >[0];
    // Shipped template: same OSCAL uuid, or the same document/template title.
    const nist = readJson('nist-sp800-53-rev5-catalog.json.gz') as {
      catalog: { uuid: string; metadata: { title: string } };
    };
    expect(suggestCatalogKey(docTitled('Anything'), nist.catalog.uuid)).toBe('NIST80053');
    expect(suggestCatalogKey(docTitled('Anwenderkatalog Grundschutz++'))).toBe('BSIGSPP');
    expect(suggestCatalogKey(docTitled('  NIST Cybersecurity Framework (CSF) 2.0 '))).toBe(
      'NISTCSF2',
    );
    expect(
      suggestCatalogKey(docTitled('Verordnung (EU) 2016/679 – Datenschutz-Grundverordnung')),
    ).toBe('DSGVO');
    // Known standards named in a title of another edition.
    expect(
      suggestCatalogKey(docTitled(nist.catalog.metadata.title.replace('5.2.0', '5.3.0'))),
    ).toBe('NIST80053');
    expect(suggestCatalogKey(docTitled('NIST SP 800-53 Rev. 5 moderate baseline'))).toBe(
      'NIST80053',
    );
    expect(suggestCatalogKey(docTitled('IT-Grundschutz-Kompendium Edition 2023'))).toBe('BSIGSPP');
    expect(suggestCatalogKey(docTitled('ISO/IEC 27001:2022 Annex A (skeleton)'))).toBe('ISO27001');
    expect(suggestCatalogKey(docTitled('PCI DSS v4.0.1'))).toBe('PCIDSS');
    expect(suggestCatalogKey(docTitled('Regulation (EU) 2022/2554 (DORA)'))).toBe('DORA');
    // Otherwise the acronym.
    expect(suggestCatalogKey(docTitled('Internal Hosting Rules'), 'no-such-uuid')).toBe('IHR');
  });

  it('previews imports with the suggested key, free in the workspace', async () => {
    const bsi = readJson('bsi-grundschutzpp-resolved-catalog.json.gz');
    const p1 = await previewCatalogImport(ctx(cm), { oscal: bsi });
    expect(p1.suggestedKey).toMatch(/^BSIGSPP\d*$/);
    // Another document whose key is taken gets a counter.
    const small = readJson('small-catalog.json') as {
      catalog: { uuid: string; metadata: { title: string } };
    };
    const copy = structuredClone(small);
    copy.catalog.uuid = '9d2a3c7e-3a57-4f0e-9a51-6d1a51c0f001';
    copy.catalog.metadata.title = `Quarterly Uptime Review ${randomBytes(2).toString('hex')}`;
    const p2 = await previewCatalogImport(ctx(cm), { oscal: JSON.stringify(copy) });
    expect(p2.suggestedKey).toMatch(/^QUR/);
    await importCatalog(ctx(cm), { oscal: copy });
    const p3 = await previewCatalogImport(ctx(cm), { oscal: copy });
    expect(p3.suggestedKey).not.toBe(p2.suggestedKey);
    expect(p3.suggestedKey.startsWith(p2.suggestedKey.slice(0, 3))).toBe(true);
  });

  it('exports with source and licence attribution, as Markdown, and guards text-restricted templates', async () => {
    const key = catalogKey();
    await importCatalog(ctx(cm), {
      catalog: key,
      oscal: readJson('small-catalog.json'),
      source: {
        licence: 'CC BY-SA 4.0',
        attribution: 'Small catalog\nby SpecHub',
        url: 'https://example.test/catalog.json',
      },
    });
    const oscal = await exportCatalog(ctx(member), key, 'latest', 'oscal');
    expect(oscal).toMatchObject({
      filename: `${key}-r1.oscal.json`,
      contentType: expect.stringContaining('application/json'),
    });
    const meta = (JSON.parse(oscal.body) as { catalog: { metadata: Record<string, unknown> } })
      .catalog.metadata;
    expect(meta.props).toEqual(
      expect.arrayContaining([
        { name: 'source-licence', ns: 'urn:spechub:oscal', value: 'CC BY-SA 4.0' },
        { name: 'source-attribution', ns: 'urn:spechub:oscal', value: 'Small catalog by SpecHub' },
      ]),
    );
    expect(meta.links).toContainEqual({ href: 'https://example.test/catalog.json', rel: 'source' });
    expectSchemaValid(JSON.parse(oscal.body));
    const md = await exportCatalog(ctx(member), key, 'latest', 'markdown');
    expect(md.body).toMatch(/^# SpecHub Small Test Catalog/);
    expect(md.body).toContain('> Licence: CC BY-SA 4.0');
    expect(md.body).toContain('ID: `org-1`');
    await expectCode(exportCatalog(ctx(member), key, 'approved', 'oscal'), 'NOT_FOUND');

    // ADR-19: a text-restricted catalog (ISO skeleton) refuses licensed text as a template.
    const iso = catalogKey();
    await createCatalog(ctx(cm), {
      key: iso,
      title: 'Skeleton',
      kind: 'external',
      source: { licence: 'licensed', textRestricted: true },
    });
    await createCatalogRevision(ctx(cm), iso, {
      document: {
        groups: [{ id: 'A.5', title: 'Org', controls: [{ id: 'A.5.1', title: 'Policies' }] }],
      },
    });
    expect((await exportCatalog(ctx(cm), iso, 1, 'oscal', { asTemplate: true })).body).toContain(
      'A.5.1',
    );
    await createCatalogRevision(ctx(cm), iso, {
      document: {
        groups: [
          {
            id: 'A.5',
            title: 'Org',
            controls: [
              { id: 'A.5.1', title: 'Policies', statement: 'Customer text from the standard' },
            ],
          },
        ],
      },
    });
    await expect(
      exportCatalog(ctx(cm), iso, 2, 'oscal', { asTemplate: true }),
    ).rejects.toMatchObject({ code: 'CONFLICT', details: { controls: ['A.5.1'] } });
    expect((await exportCatalog(ctx(cm), iso, 2, 'oscal')).body).toContain('Customer text');
  });
});

describe('catalog templates (REQ-2.9, ADR-19)', () => {
  it('lists the EU, German, NIST and OWASP templates with source and licence; no ISO', async () => {
    const list = await listCatalogTemplates(ctx(member));
    expect(list.map((t) => t.key)).toEqual(
      expect.arrayContaining(['BSIGSPP', 'EUAIACT', 'EUAIACTDE', 'NIST80053']),
    );
    expect(list.map((t) => t.key)).toEqual(
      expect.arrayContaining(['BFSG', 'BFSGV', 'BITV20', 'OWASPSCP', 'WCAG22']),
    );
    expect(list.map((t) => t.key)).toEqual(
      expect.arrayContaining([
        'BSIG2025',
        'CRA',
        'CRADE',
        'DSGVO',
        'GDPR',
        'NIS2',
        'NIS2DE',
        'NISTAIRMF',
        'NISTCSF2',
        'NISTSSDF',
        'OWASPASVS',
        'OWASPLLM10',
      ]),
    );
    for (const t of list) {
      expect(t.source.licence).not.toBe('');
      expect(t.source.attribution).not.toBe('');
      expect(t.source.url).toMatch(/^https?:\/\//);
      expect(t.notice).toMatch(/licen[cs]e|Lizenz/i);
      expect(t.source.textRestricted).toBe(false);
    }
    expect(list.find((t) => t.key === 'BSIGSPP')!.source.licence).toContain('CC BY-SA 4.0');
    expect(list.find((t) => t.key === 'EUAIACT')!.source.licence).toContain('2011/833/EU');
    for (const key of ['GDPR', 'DSGVO', 'NIS2', 'NIS2DE', 'CRA', 'CRADE']) {
      expect(list.find((t) => t.key === key)!.source.licence).toContain('2011/833/EU');
    }
    expect(list.find((t) => t.key === 'BSIG2025')!.source.licence).toContain('§ 5 Abs. 1 UrhG');
    for (const key of ['NISTCSF2', 'NISTSSDF', 'NISTAIRMF']) {
      expect(list.find((t) => t.key === key)!.source.licence).toContain('17 U.S.C. § 105');
    }
    for (const key of ['OWASPASVS', 'OWASPLLM10']) {
      expect(list.find((t) => t.key === key)!.source.licence).toContain('CC BY-SA 4.0');
      expect(list.find((t) => t.key === key)!.notice).toContain('SHA-256');
    }
    expect(JSON.stringify(list)).not.toMatch(/ISO\/IEC 27001 skeleton/);
  });

  it('installs the EU AI Act as a draft with chapters, sections, articles and annexes', async () => {
    const key = catalogKey();
    const { entries } = await auditOf(() =>
      installCatalogTemplate(ctx(cm), 'EUAIACT', { catalog: key }),
    );
    expect(entries.map((e) => e.action)).toEqual(['catalog.imported']);
    expect(entries[0]!.after).toMatchObject({ template: 'EUAIACT', catalogCreated: true });
    const cat = await getCatalog(ctx(member), key);
    expect(cat.source).toMatchObject({
      url: 'http://data.europa.eu/eli/reg/2024/1689/oj',
      licence: expect.stringContaining('2011/833/EU'),
    });
    expect(cat.revisions).toEqual([
      expect.objectContaining({
        number: 1,
        status: 'draft',
        counts: { groups: 30, controls: 126, withdrawn: 0 },
      }),
    ]);
    const art13 = await getControl(ctx(member), key, 'Art.13', { revision: 1 });
    expect(art13.control).toMatchObject({
      label: 'Article 13',
      title: 'Transparency and provision of information to deployers',
    });
    expect(art13.control.statement).toContain('High-risk AI systems shall be designed');
    expect(art13.groups.map((g) => g.id)).toEqual(['Ch.III', 'Ch.III.Sec.2']);
    const art5 = await getControl(ctx(member), key, 'Art.5', { revision: 1 });
    expect(art5.groups.map((g) => g.id)).toEqual(['Ch.II']);
    const annex = await getControl(ctx(member), key, 'Annex.III', { revision: 1 });
    expect(annex.control.statement).toContain('Biometrics');
    // The export carries the attribution and validates.
    const out = JSON.parse((await exportCatalog(ctx(member), key, 1, 'oscal')).body) as {
      catalog: { metadata: { props: { name: string; value: string }[] } };
    };
    expect(out.catalog.metadata.props.map((p) => p.name)).toEqual(
      expect.arrayContaining(['source-licence', 'source-attribution']),
    );
    expectSchemaValid(out);
    // Installing again under the same key conflicts; members cannot install.
    await expectCode(installCatalogTemplate(ctx(cm), 'EUAIACT', { catalog: key }), 'CONFLICT');
    await expectCode(
      installCatalogTemplate(ctx(member), 'EUAIACT', { catalog: catalogKey() }),
      'FORBIDDEN',
    );
    await expectCode(installCatalogTemplate(ctx(cm), 'ISO27001'), 'NOT_FOUND');
  });

  it('installs the German AI Act and the BSI template', async () => {
    const de = catalogKey();
    await installCatalogTemplate(ctx(cm), 'EUAIACTDE', { catalog: de });
    const art13 = await getControl(ctx(member), de, 'Art.13', { revision: 1 });
    expect(art13.control.label).toBe('Artikel 13');
    const bsi = catalogKey();
    const rev = await installCatalogTemplate(ctx(cm), 'BSIGSPP', { catalog: bsi });
    expect(rev.counts).toMatchObject({ controls: 1001 });
    expect((await getCatalog(ctx(member), bsi)).source.licence).toContain('CC BY-SA 4.0');
  }, 60_000);

  it('installs the CRA with Annex I requirements, the BSIG and NIST CSF 2.0 as drafts', async () => {
    const cra = catalogKey();
    const rev = await installCatalogTemplate(ctx(cm), 'CRA', { catalog: cra });
    expect(rev.counts).toEqual({ groups: 12, controls: 100, withdrawn: 0 });
    const req = await getControl(ctx(member), cra, 'Annex.I.Part.I.2.a', { revision: 1 });
    expect(req.control.label).toBe('Annex I Part I (2)(a)');
    expect(req.groups.map((g) => g.id)).toEqual(['Annex.I', 'Annex.I.Part.I']);
    expect((await getCatalog(ctx(member), cra)).source).toMatchObject({
      url: 'http://data.europa.eu/eli/reg/2024/2847/oj',
      licence: expect.stringContaining('2011/833/EU'),
    });
    const bsig = catalogKey();
    await installCatalogTemplate(ctx(cm), 'BSIG2025', { catalog: bsig });
    const p30 = await getControl(ctx(member), bsig, 'Par.30', { revision: 1 });
    expect(p30.control.label).toBe('§ 30');
    expect(p30.groups.map((g) => g.id)).toEqual(['Teil.3', 'Teil.3.Kap.2']);
    const csf = catalogKey();
    await installCatalogTemplate(ctx(cm), 'NISTCSF2', { catalog: csf });
    const out = JSON.parse((await exportCatalog(ctx(member), csf, 1, 'oscal')).body) as unknown;
    expectSchemaValid(out);
  }, 60_000);

  it('installs the accessibility and secure coding templates (WCAG, BFSG, BFSGV, BITV, OWASP SCP)', async () => {
    const counts: [string, number, number][] = [
      ['WCAG22', 87, 1],
      ['BFSG', 44, 0],
      ['BFSGV', 22, 0],
      ['BITV20', 13, 1],
      ['OWASPSCP', 218, 0],
    ];
    const keys: Record<string, string> = {};
    for (const [template, controls, withdrawn] of counts) {
      keys[template] = catalogKey();
      const rev = await installCatalogTemplate(ctx(cm), template, { catalog: keys[template] });
      expect(rev.counts, template).toMatchObject({ controls, withdrawn });
    }
    expect((await getCatalog(ctx(member), keys.WCAG22!)).source.licence).toContain(
      'W3C Document License',
    );
    const sc = await getControl(ctx(member), keys.WCAG22!, 'SC.1.4.3', { revision: 1 });
    expect(sc.control).toMatchObject({ label: '1.4.3', title: 'Contrast (Minimum)' });
    expect(sc.groups.map((g) => g.id)).toEqual(['Principle.1', 'Guideline.1.4']);
    // BFSGV has no divisions: catalog-level controls survive the database and the export.
    const p6 = await getControl(ctx(member), keys.BFSGV!, 'Par.6', { revision: 1 });
    expect(p6.groups).toEqual([]);
    expect(p6.control.label).toBe('§ 6');
    expectSchemaValid(JSON.parse((await exportCatalog(ctx(member), keys.BFSGV!, 1, 'oscal')).body));
  }, 60_000);
});

describe('update sources (REQ-2.8)', () => {
  let server: Server;
  let body = '';
  let status = 200;
  let base = '';
  const small = readJson('small-catalog.json') as {
    catalog: { metadata: Record<string, unknown>; groups: { controls?: { title: string }[] }[] };
  };

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    configureIntegrations({ allowPrivate: true });
  });
  afterAll(async () => {
    configureIntegrations({});
    await new Promise((resolve) => server.close(resolve));
  });

  it('refuses private and non-https URLs unless private targets are allowed; compliance managers only', async () => {
    const key = catalogKey();
    await importCatalog(ctx(cm), { catalog: key, oscal: small });
    configureIntegrations({});
    try {
      await expectCode(
        setCatalogUpdateSource(ctx(cm), key, { url: `${base}/c.json` }),
        'VALIDATION_FAILED',
      );
      await expectCode(
        setCatalogUpdateSource(ctx(cm), key, { url: 'http://example.test/c.json' }),
        'VALIDATION_FAILED',
      );
      const ok = await setCatalogUpdateSource(ctx(cm), key, {
        url: 'https://example.test/c.json',
        interval: 'daily',
      });
      expect(ok).toMatchObject({ kind: 'url', format: 'oscal-json', interval: 'daily' });
    } finally {
      configureIntegrations({ allowPrivate: true });
    }
    await expectCode(
      setCatalogUpdateSource(ctx(member), key, { url: 'https://example.test/c.json' }),
      'FORBIDDEN',
    );
    await expectCode(checkCatalogUpdate(ctx(member), key), 'FORBIDDEN');
    await removeCatalogUpdateSource(ctx(cm), key);
    expect((await getCatalog(ctx(cm), key)).updateSource).toBeNull();
    await expectCode(removeCatalogUpdateSource(ctx(cm), key), 'NOT_FOUND');
  });

  it('AC-2.8.1: a new edition creates exactly one draft with the diff; the approved revision stays', async () => {
    const key = catalogKey();
    await importCatalog(ctx(cm), { catalog: key, oscal: small });
    await approve(key, 1);
    const { entries: setAudit } = await auditOf(() =>
      setCatalogUpdateSource(ctx(cm), key, { url: `${base}/catalog.json`, interval: 'weekly' }),
    );
    expect(setAudit.map((e) => e.action)).toEqual(['catalog.update_source_set']);

    // Same content as the approved revision: nothing to review.
    body = JSON.stringify(small);
    expect(await checkCatalogUpdate(ctx(cm), key)).toMatchObject({
      changed: false,
      status: 'unchanged content',
    });
    expect(await checkCatalogUpdate(ctx(cm), key)).toMatchObject({ status: 'unchanged' });

    // The source publishes a new edition.
    const next = structuredClone(small);
    next.catalog.metadata.version = '2.0';
    const first = next.catalog.groups[1]!.controls![0]!;
    first.title = `${first.title} (revised)`;
    body = JSON.stringify(next);
    const { entries, error } = await auditOf(() => checkCatalogUpdate(ctx(cm), key));
    expect(error).toBeUndefined();
    expect(entries.map((e) => [e.action, e.object_id])).toEqual([
      ['catalog.update_checked', `CATALOG/${key}/r2`],
    ]);
    const after = entries[0]!.after as Record<string, unknown>;
    expect(after).toMatchObject({
      changed: true,
      revision: 2,
      basedOn: 1,
      version: '2.0',
      summary: { changed: 1, added: 0, removed: 0 },
      notifiedProjects: [],
    });
    const cat = await getCatalog(ctx(cm), key);
    expect(cat.revisions.map((r) => [r.number, r.status, r.authorKind])).toEqual([
      [1, 'approved', 'human'],
      [2, 'draft', 'system'],
    ]);
    expect(cat.updateSource).toMatchObject({ lastStatus: 'draft revision 2 created' });
    const diff = await diffCatalogRevisions(ctx(cm), key, 1, 2);
    expect(diff.controls).toEqual([
      expect.objectContaining({ change: 'changed', fields: ['title'] }),
    ]);

    // Checking again never creates a second draft (same or yet another edition).
    expect(await checkCatalogUpdate(ctx(cm), key)).toMatchObject({ status: 'unchanged' });
    next.catalog.metadata.version = '3.0';
    body = JSON.stringify(next);
    expect(await checkCatalogUpdate(ctx(cm), key)).toMatchObject({
      changed: false,
      status: expect.stringMatching(/^pending: update draft revision 2/),
    });
    expect((await getCatalog(ctx(cm), key)).revisions).toHaveLength(2);
    expect((await getCatalogRevision(ctx(cm), key, 'approved', { content: false })).number).toBe(1);
  });

  it('AC-2.8.1 event: catalog.update_available reaches every project subscribed to the catalog', async () => {
    const key = catalogKey();
    await importCatalog(ctx(cm), { catalog: key, oscal: small });
    await approve(key, 1);
    const [t1, t2, other] = await Promise.all([makeTeam(), makeTeam(), makeTeam()]);
    for (const t of [t1, t2]) {
      await subscribe(ctx(t.maintainer), t.key, { catalog: key, revision: 1 });
    }
    await setCatalogUpdateSource(ctx(cm), key, { url: `${base}/catalog.json` });
    const next = structuredClone(small);
    next.catalog.metadata.version = '9.0';
    const first = next.catalog.groups[1]!.controls![0]!;
    first.title = `${first.title} (new edition)`;
    body = JSON.stringify(next);
    expect(await checkCatalogUpdate(ctx(cm), key)).toMatchObject({ changed: true, revision: 2 });
    const events = await db
      .selectFrom('domain_events as e')
      .innerJoin('projects as p', 'p.id', 'e.project_id')
      .select(['p.key', 'e.payload'])
      .where('e.type', '=', 'catalog.update_available')
      .where('p.key', 'in', [t1.key, t2.key, other.key])
      .orderBy('p.key')
      .execute();
    expect(events.map((e) => e.key)).toEqual([t1.key, t2.key].sort());
    expect(events[0]!.payload).toMatchObject({ data: { catalog: key, revision: 2 } });
  });

  it('records fetch and parse errors without creating a draft', async () => {
    const key = catalogKey();
    await importCatalog(ctx(cm), { catalog: key, oscal: small });
    await setCatalogUpdateSource(ctx(cm), key, { url: `${base}/broken.json` });
    status = 500;
    expect(await checkCatalogUpdate(ctx(cm), key)).toMatchObject({
      changed: false,
      status: 'error: HTTP 500',
    });
    status = 200;
    body = '{"catalog": {}}';
    expect((await checkCatalogUpdate(ctx(cm), key)).status).toMatch(/^error: /);
    const failing = await checkCatalogUpdate(ctx(cm), key, {
      fetch: () => Promise.reject(new Error('connection refused')),
    });
    expect(failing.status).toBe('error: connection refused');
    expect((await getCatalog(ctx(cm), key)).revisions).toHaveLength(1);
  });

  it('the scheduled run checks due sources only (injected now and fetch)', async () => {
    const key = catalogKey();
    await importCatalog(ctx(cm), { catalog: key, oscal: small });
    await approve(key, 1);
    await setCatalogUpdateSource(ctx(cm), key, {
      url: 'https://example.test/x.json',
      interval: 'weekly',
    });
    const next = structuredClone(small);
    next.catalog.metadata.version = '9';
    const fetched: string[] = [];
    const fetch = (url: string) => {
      fetched.push(url);
      return Promise.resolve(Buffer.from(JSON.stringify(next)));
    };
    const t0 = new Date('2030-01-01T00:00:00Z');
    const day = 24 * 3600_000;
    const first = await runCatalogUpdateChecks(db, { now: t0, fetch });
    expect(first.checked).toBeGreaterThanOrEqual(1);
    expect(fetched).toContain('https://example.test/x.json');
    const revs = (await getCatalog(ctx(cm), key)).revisions;
    expect(revs.map((r) => [r.number, r.status, r.author])).toEqual([
      [1, 'approved', 'Clara'],
      [2, 'draft', 'SpecHub catalog update check'],
    ]);
    fetched.length = 0;
    await runCatalogUpdateChecks(db, { now: new Date(t0.getTime() + day), fetch });
    expect(fetched).not.toContain('https://example.test/x.json');
    await runCatalogUpdateChecks(db, { now: new Date(t0.getTime() + 8 * day), fetch });
    expect(fetched).toContain('https://example.test/x.json');
    expect((await getCatalog(ctx(cm), key)).revisions).toHaveLength(2);
  });
});

describe('SoA as OSCAL component definition (REQ-2.17)', () => {
  const validateComponent = validator('oscal_component_schema.json');
  const soa = (project: string): StatementOfApplicability => ({
    project: { key: project, name: `Project ${project}` },
    generatedAt: '2026-12-15T10:00:00Z',
    catalogs: [
      {
        key: 'EUAIACT',
        title: 'EU AI Act',
        revision: 1,
        controls: [
          { id: 'Art.13', status: 'applicable', scope: 'requirements', requirements: ['REQ-1.2'] },
          { id: 'Art.5', status: 'not_applicable', justification: 'No prohibited practices.' },
          {
            id: 'Art.15',
            status: 'deviation',
            justification: 'Robustness tests follow.',
            deviation: { owner: 'Maria', deadline: '2027-03-31', state: 'approved' },
          },
        ],
      },
    ],
  });

  it('exports the SoA of a project readable by the caller (loader injected until M2)', async () => {
    const t = await makeTeam();
    const out = await exportSoaOscal(ctx(t.reader), t.key, {
      load: (_c, key) => Promise.resolve(soa(key)),
      now: new Date('2026-12-15T10:00:00Z'),
    });
    expect(out).toMatchObject({
      project: t.key,
      filename: `${t.key}-soa-2026-12-15.oscal.json`,
      contentType: expect.stringContaining('application/json'),
    });
    const doc = JSON.parse(out.body) as Record<string, unknown>;
    const ok = validateComponent(doc);
    expect(ok ? [] : validateComponent.errors?.slice(0, 5)).toEqual([]);
    const reqs = (
      doc as {
        'component-definition': {
          components: {
            'control-implementations': {
              'implemented-requirements': {
                'control-id': string;
                props: { name: string; value: string }[];
              }[];
            }[];
          }[];
        };
      }
    )['component-definition'].components[0]!['control-implementations'][0]![
      'implemented-requirements'
    ];
    expect(
      reqs.map((r) => [r['control-id'], r.props.find((p) => p.name === 'applicability')?.value]),
    ).toEqual([
      ['Art.13', 'applicable'],
      ['Art.5', 'not-applicable'],
      ['Art.15', 'deviation'],
    ]);
    await expect(
      exportSoaOscal(ctx(t.outsider), t.key, { load: (_c, key) => Promise.resolve(soa(key)) }),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^(FORBIDDEN|NOT_FOUND)$/) });
    // The default loader reads the project's SoA: no subscriptions, no implementations.
    const empty = JSON.parse((await exportSoaOscal(ctx(t.reader), t.key)).body);
    expect(validateComponent(empty) ? [] : validateComponent.errors?.slice(0, 5)).toEqual([]);
  });

  it('AC-2.17.1 through the database: applicable, not applicable and deviating controls validate', async () => {
    const t = await makeTeam();
    await createSpec(ctx(t.contributor), t.key, {
      title: 'Checkout',
      content: { requirements: [{ priority: 'must', text: 'Pay by card' }] },
    });
    await submitRevision(ctx(t.contributor), t.key, 'SPEC-1', 1, 1);
    await approveRevision(ctx(t.maintainer), t.key, 'SPEC-1', 1, 2);
    const key = catalogKey();
    await createCatalog(ctx(cm), { key, title: 'EU AI Act' });
    await createCatalogRevision(ctx(cm), key, {
      document: {
        groups: [
          {
            id: 'III',
            title: 'High-risk',
            controls: [
              { id: 'Art.13', title: 'Transparency' },
              { id: 'Art.5', title: 'Prohibited practices' },
              { id: 'Art.15', title: 'Robustness' },
            ],
          },
        ],
      },
    });
    await approve(key, 1);
    await subscribe(ctx(t.maintainer), t.key, { catalog: key, revision: 1 });
    await setApplicability(ctx(t.maintainer), t.key, key, 'Art.13', {
      status: 'applicable',
      requirements: ['REQ-1.1'],
    });
    await setApplicability(ctx(t.maintainer), t.key, key, 'Art.5', {
      status: 'not_applicable',
      justification: 'No prohibited practices.',
    });
    const deadline = new Date(Date.now() + 100 * 86_400_000).toISOString().slice(0, 10);
    await setApplicability(ctx(t.maintainer), t.key, key, 'Art.15', {
      status: 'deviation',
      justification: 'Robustness tests follow.',
      deviation: { owner: t.maintainer.userId, deadline },
    });
    const body = await exportStatementOfApplicability(ctx(t.reader), t.key, 'oscal');
    const doc = JSON.parse(body) as {
      'component-definition': {
        components: {
          'control-implementations': {
            'implemented-requirements': {
              'control-id': string;
              props: { name: string; value: string }[];
            }[];
          }[];
        }[];
      };
    };
    expect(validateComponent(doc) ? [] : validateComponent.errors?.slice(0, 5)).toEqual([]);
    const reqs =
      doc['component-definition'].components[0]!['control-implementations'][0]![
        'implemented-requirements'
      ];
    expect(
      reqs.map((r) => [r['control-id'], r.props.find((p) => p.name === 'applicability')?.value]),
    ).toEqual([
      ['Art.13', 'applicable'],
      ['Art.5', 'not-applicable'],
      ['Art.15', 'deviation'],
    ]);
    expect(JSON.stringify(reqs[2])).toContain(deadline);
  });
});
