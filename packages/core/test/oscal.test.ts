import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { Ajv, type ValidateFunction } from 'ajv';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../src/errors.ts';
import {
  parseOscalCatalog,
  renderOscalCatalog,
  renderOscalComponentDefinition,
  renderParameterInsertions,
  type CatalogDocument,
  type ControlDoc,
  type GroupDoc,
  type StatementOfApplicability,
} from '../src/index.ts';

const require = createRequire(import.meta.url);
const addFormats = require('ajv-formats') as (ajv: Ajv) => Ajv;

const fixture = (name: string) => new URL(`./fixtures/oscal/${name}`, import.meta.url);
const readJson = (name: string): unknown => {
  const raw = readFileSync(fixture(name));
  return JSON.parse((name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8'));
};

function validator(schema: string): ValidateFunction {
  const ajv = new Ajv({ strict: false, allErrors: false });
  addFormats(ajv);
  return ajv.compile(readJson(schema) as object);
}
const validateCatalog = validator('oscal_catalog_schema.json');
const validateComponent = validator('oscal_component_schema.json');

function expectSchemaValid(validate: ValidateFunction, doc: unknown) {
  const ok = validate(doc);
  expect(ok ? [] : validate.errors?.slice(0, 5)).toEqual([]);
}

/** Deep copy with sorted object keys ("key normalisation"). */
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

/** Normalised catalog without the fields an export is allowed to change (AC-2.7.1). */
function comparable(doc: unknown): unknown {
  const copy = structuredClone(doc) as { catalog: Record<string, unknown> };
  delete copy.catalog.uuid;
  const meta = copy.catalog.metadata as Record<string, unknown>;
  delete meta['last-modified'];
  delete meta['oscal-version'];
  return normalise(copy);
}

/** Path of the first difference, or undefined (readable failures on 10 MB documents). */
function firstDiff(a: unknown, b: unknown, path = '$'): string | undefined {
  if (a === b) return undefined;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return `${path}: ${JSON.stringify(a)?.slice(0, 200)} != ${JSON.stringify(b)?.slice(0, 200)}`;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${path}: array vs object`;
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

function* walkGroups(groups: GroupDoc[], depth = 0): Generator<[GroupDoc, number]> {
  for (const g of groups) {
    yield [g, depth];
    yield* walkGroups(g.groups, depth + 1);
  }
}
function* walkControls(doc: CatalogDocument): Generator<ControlDoc> {
  function* inner(cs: ControlDoc[]): Generator<ControlDoc> {
    for (const c of cs) {
      yield c;
      yield* inner(c.controls);
    }
  }
  yield* inner(doc.controls);
  for (const [g] of walkGroups(doc.groups)) yield* inner(g.controls);
}
const findControl = (doc: CatalogDocument, id: string) =>
  [...walkControls(doc)].find((c) => c.id === id);

function expectError(fn: () => unknown, code: string, message: RegExp): DomainError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe(code);
    expect((e as DomainError).message).toMatch(message);
    return e as DomainError;
  }
  throw new Error('expected an error');
}

describe('OSCAL small catalog (ADR-24)', () => {
  const source = readJson('small-catalog.json');
  const doc = parseOscalCatalog(source);

  it('models groups, nested controls, labels, withdrawn and alt-identifier', () => {
    expect(doc.metadata).toMatchObject({
      title: 'SpecHub Small Test Catalog',
      version: '1.0',
      lastModified: '2026-12-10T12:00:00Z',
      published: '2026-12-01T00:00:00Z',
      oscalVersion: '1.1.2',
    });
    expect([...walkGroups(doc.groups)].map(([g, d]) => `${d}:${g.id}`)).toEqual([
      '0:org',
      '1:org.gov',
      '0:tech',
    ]);
    expect(doc.groups[0]).toMatchObject({ class: 'family', title: 'Organisation' });
    expect(doc.groups[0]!.extra).toHaveProperty('props');
    expect(doc.groups[0]!.extra).toHaveProperty('parts');
    expect([...walkControls(doc)].map((c) => c.id)).toEqual([
      'top-1',
      'org-1',
      'org-1.1',
      'org-1.2',
      'org-2',
      'tech-1',
    ]);
    const org1 = findControl(doc, 'org-1')!;
    expect(org1).toMatchObject({
      class: 'base',
      label: 'ORG-1',
      title: 'Policy',
      withdrawn: false,
      altId: '0a3c5e7f-1111-4222-8333-944455556666',
      guidance: 'Policies are **short** and readable.',
    });
    expect(org1.statement).toBe(
      [
        'The organisation:',
        '',
        '- a. Develops a policy and reviews it {{ insert: param, org-1_prm_1 }};',
        '  - 1. Disseminates it to {{ insert: param, org-1_prm_2 }}.',
        '- b. Designates an owner.',
      ].join('\n'),
    );
    expect(org1.props.find((p) => p.name === 'sec_level')?.value).toBe('normal-SdT');
    expect(org1.links).toEqual([{ href: '#org-2', rel: 'related' }]);
    expect(Object.keys(org1.extra ?? {}).sort()).toEqual(['params', 'parts']);
    expect(findControl(doc, 'org-1.2')).toMatchObject({ withdrawn: true, statement: '' });
    expect(findControl(doc, 'org-1.1')!.extra).toEqual(
      expect.objectContaining({
        params: [expect.objectContaining({ remarks: 'Unmodelled field.' })],
      }),
    );
    expect(findControl(doc, 'org-2')!.label).toBeUndefined();
    expect(Object.keys(doc.extra).sort()).toEqual(['back-matter', 'metadata', 'params']);
    expect(Object.keys(doc.extra.metadata as object).sort()).toEqual(['remarks', 'roles']);
  });

  it('round-trips unchanged and validates against the v1.2.3 catalog schema (AC-2.7.1)', () => {
    const out = renderOscalCatalog(doc, { uuid: '11111111-2222-4333-8444-555555555555' });
    expect(out.catalog.metadata['oscal-version']).toBe('1.2.3');
    expect(out.catalog.uuid).toBe('11111111-2222-4333-8444-555555555555');
    expect(firstDiff(comparable(out), comparable(source))).toBeUndefined();
    expectSchemaValid(validateCatalog, out);
    // Rendering is repeatable and does not mutate the document.
    expect(comparable(renderOscalCatalog(doc))).toEqual(comparable(out));
  });

  it('re-renders edited fields and stays schema-valid', () => {
    const edited = structuredClone(doc);
    const org1 = findControl(edited, 'org-1')!;
    org1.statement = 'The organisation develops a policy.';
    org1.label = 'ORG-1a';
    org1.withdrawn = true;
    org1.altId = undefined;
    const tech1 = findControl(edited, 'tech-1')!;
    tech1.guidance = '';
    const top1 = findControl(edited, 'top-1')!;
    top1.guidance = 'New guidance.';
    edited.groups[1]!.controls.push({
      id: 'tech-2',
      label: 'TECH-2',
      title: 'Added control',
      statement: 'Back up data.',
      guidance: '',
      props: [],
      links: [],
      withdrawn: false,
      controls: [],
    });
    const out = renderOscalCatalog(edited, { lastModified: '2026-12-15T00:00:00Z', version: 'r2' });
    expectSchemaValid(validateCatalog, out);
    const json = JSON.stringify(out);
    const back = parseOscalCatalog(json);
    expect(back.metadata).toMatchObject({ version: 'r2', lastModified: '2026-12-15T00:00:00Z' });
    const b1 = findControl(back, 'org-1')!;
    expect(b1).toMatchObject({
      statement: 'The organisation develops a policy.',
      label: 'ORG-1a',
      withdrawn: true,
      guidance: 'Policies are **short** and readable.',
    });
    expect(b1.altId).toBeUndefined();
    // Statement part keeps its id; passthrough parts stay in place.
    const parts = (b1.extra!.parts as { id: string; name: string }[]).map((p) => p.id);
    expect(parts).toEqual(['org-1_smt', 'org-1_gdn', 'org-1_obj']);
    // zero-padded label untouched, class-less label replaced in place, status appended.
    expect(b1.props.map((p) => `${p.name}=${p.value}`)).toEqual([
      'label=ORG-01',
      'label=ORG-1a',
      'sort-id=org-01',
      'sec_level=normal-SdT',
      'status=withdrawn',
    ]);
    expect(findControl(back, 'tech-1')).toMatchObject({ guidance: '' });
    expect(findControl(back, 'top-1')!.extra!.parts).toEqual([
      expect.objectContaining({ name: 'statement' }),
      { id: 'top-1_gdn', name: 'guidance', prose: 'New guidance.' },
    ]);
    expect(findControl(back, 'tech-2')).toMatchObject({
      label: 'TECH-2',
      statement: 'Back up data.',
      extra: { parts: [{ id: 'tech-2_smt', name: 'statement', prose: 'Back up data.' }] },
    });
  });

  it('rejects duplicate IDs with CONFLICT naming the ID (AC-2.1.1)', () => {
    const dup = structuredClone(source) as {
      catalog: { groups: { controls?: { id: string }[] }[] };
    };
    dup.catalog.groups[1]!.controls![0]!.id = 'org-1.1';
    const e = expectError(() => parseOscalCatalog(dup), 'CONFLICT', /Duplicate ID "org-1\.1"/);
    expect(e.details).toMatchObject({ id: 'org-1.1', path: '$.catalog.groups[1].controls[0]' });
    const dupGroup = structuredClone(source) as { catalog: { groups: { id: string }[] } };
    dupGroup.catalog.groups[1]!.id = 'org';
    expectError(() => parseOscalCatalog(dupGroup), 'CONFLICT', /Duplicate ID "org"/);
  });

  it('rejects unsupported OSCAL versions, profiles and malformed documents with a path', () => {
    const v2 = structuredClone(source) as { catalog: { metadata: Record<string, unknown> } };
    v2.catalog.metadata['oscal-version'] = '2.0.0';
    const e = expectError(() => parseOscalCatalog(v2), 'VALIDATION_FAILED', /2\.0\.0/);
    expect(e.hint).toMatch(/1\.0\.0 to 1\.2\.x/);
    expect(e.details).toEqual({
      issues: [{ path: '$.catalog.metadata.oscal-version', message: expect.any(String) }],
    });
    for (const version of ['1.0.0', '1.1.3', '1.2.3']) {
      v2.catalog.metadata['oscal-version'] = version;
      expect(parseOscalCatalog(v2).metadata.oscalVersion).toBe(version);
    }
    v2.catalog.metadata['oscal-version'] = '1.3.0';
    expectError(() => parseOscalCatalog(v2), 'VALIDATION_FAILED', /unsupported/);

    const profile = expectError(
      () => parseOscalCatalog({ profile: { uuid: 'x' } }),
      'VALIDATION_FAILED',
      /profiles/,
    );
    expect(profile.hint).toMatch(/Resolve/);
    expectError(() => parseOscalCatalog('{nope'), 'VALIDATION_FAILED', /invalid JSON/);
    expectError(() => parseOscalCatalog([]), 'VALIDATION_FAILED', /^\$:/);

    const noTitle = structuredClone(source) as {
      catalog: { groups: { groups: { controls: Record<string, unknown>[] }[] }[] };
    };
    delete noTitle.catalog.groups[0]!.groups[0]!.controls[1]!.title;
    expectError(
      () => parseOscalCatalog(noTitle),
      'VALIDATION_FAILED',
      /^\$\.catalog\.groups\[0\]\.groups\[0\]\.controls\[1\]\.title:/,
    );
  });

  it('renders parameter insertions with values, selections or labels', () => {
    const org1 = findControl(doc, 'org-1')!;
    const params = org1.extra!.params as never;
    expect(renderParameterInsertions(org1.statement, params)).toContain(
      'reviews it [Assignment: organization-defined frequency];',
    );
    expect(renderParameterInsertions(org1.statement, params)).toContain(
      'to [Selection (one or more): managers; staff].',
    );
    expect(
      renderParameterInsertions(
        'Uses {{ insert: param, tc-prm-global }} and {{insert: param, x}}',
        [{ id: 'tc-prm-global', label: 'global', values: ['42'] }],
      ),
    ).toBe('Uses 42 and [x]');
  });
});

describe('OSCAL NIST SP 800-53 rev5 (f0de6d8)', () => {
  const source = readJson('nist-sp800-53-rev5-catalog.json.gz');
  const started = performance.now();
  const doc = parseOscalCatalog(source);
  const parseMs = performance.now() - started;

  it('imports 20 families, 1196 controls (182 withdrawn) in under 30 s', () => {
    expect(parseMs).toBeLessThan(30_000);
    expect(doc.metadata).toMatchObject({ version: '5.2.0', oscalVersion: '1.2.3' });
    expect(doc.groups).toHaveLength(20);
    expect(doc.groups.every((g) => g.class === 'family' && g.groups.length === 0)).toBe(true);
    const controls = [...walkControls(doc)];
    expect(controls).toHaveLength(1196);
    expect(controls.filter((c) => c.withdrawn)).toHaveLength(182);
    const ac1 = findControl(doc, 'ac-1')!;
    expect(ac1).toMatchObject({ label: 'AC-1', title: 'Policy and Procedures' });
    expect(ac1.statement).toMatch(/^- a\. Develop, document, and disseminate to/);
    expect(ac1.guidance).toMatch(/^Access control policy and procedures address/);
    expect(findControl(doc, 'ac-2.2')!.label).toBe('AC-2(2)');
  });

  it('round-trips and validates against the v1.2.3 catalog schema', () => {
    const out = renderOscalCatalog(doc);
    expect(firstDiff(comparable(out), comparable(source))).toBeUndefined();
    expectSchemaValid(validateCatalog, out);
  });
});

describe('OSCAL BSI Grundschutz++ resolved catalog (685defc)', () => {
  const source = readJson('bsi-grundschutzpp-resolved-catalog.json.gz');
  const doc = parseOscalCatalog(source);

  it('imports 20 practices, 140 groups and 1001 controls with BSI props', () => {
    expect(doc.metadata).toMatchObject({
      title: 'Anwenderkatalog Grundschutz++',
      version: '2026-12-04T02:58:12.236022+00:00',
      oscalVersion: '1.1.3',
    });
    const groups = [...walkGroups(doc.groups)];
    expect(groups.filter(([, d]) => d === 0)).toHaveLength(20);
    expect(groups.filter(([, d]) => d === 1)).toHaveLength(140);
    expect(groups.filter(([, d]) => d > 1)).toHaveLength(0);
    expect([...walkControls(doc)]).toHaveLength(1001);
    const gc = findControl(doc, 'GC.1.1')!;
    expect(gc.title).toBe('Errichtung und Aufrechterhaltung eines ISMS');
    expect(gc.altId).toBe('80351189-6ffc-495e-a995-6219b9704724');
    expect(gc.props.find((p) => p.name === 'sec_level')?.value).toBe('normal-SdT');
    expect(gc.statement).toContain('{{ insert: param, gc.1.1-prm1 }}');
    expect(renderParameterInsertions(gc.statement, gc.extra!.params as never)).toContain(
      'nach BSI Grundschutz++ verankern',
    );
    expect(findControl(doc, 'GC.3.1.1')).toBeDefined();
  });

  it('round-trips and validates against the v1.2.3 catalog schema', () => {
    const out = renderOscalCatalog(doc);
    expect(firstDiff(comparable(out), comparable(source))).toBeUndefined();
    expectSchemaValid(validateCatalog, out);
  });
});

describe('shipped catalog templates (REQ-2.9, ADR-19, ADR-24)', () => {
  const dir = new URL('../templates/catalogs/', import.meta.url);
  const template = (key: string) => {
    const source = JSON.parse(
      gunzipSync(readFileSync(new URL(`${key}/catalog.json.gz`, dir))).toString('utf8'),
    ) as unknown;
    return { source, doc: parseOscalCatalog(source) };
  };
  /** Groups (all levels) and controls (with enhancements) per template. */
  const counts: Record<string, [number, number]> = {
    BFSG: [11, 44],
    BFSGV: [0, 22],
    BITV20: [1, 13],
    BSIG2025: [15, 70],
    BSIGSPP: [160, 1001],
    CRA: [12, 100],
    CRADE: [12, 100],
    DSGVO: [26, 99],
    EUAIACT: [30, 126],
    EUAIACTDE: [30, 126],
    GDPR: [26, 99],
    NIS2: [10, 49],
    NIS2DE: [10, 49],
    NIST80053: [20, 1196],
    NISTAIRMF: [23, 72],
    NISTCSF2: [28, 106],
    NISTSSDF: [23, 42],
    OWASPASVS: [97, 345],
    OWASPLLM10: [1, 10],
    OWASPSCP: [14, 218],
    WCAG22: [17, 87],
  };
  const keys = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  it('ships every template with known counts', () => {
    expect(keys).toEqual(expect.arrayContaining(Object.keys(counts)));
  });

  it.each(keys)(
    '%s parses, round-trips unchanged and validates against the v1.2.3 schema',
    (key) => {
      const { source, doc } = template(key);
      const expected = counts[key];
      if (expected) {
        expect([...walkGroups(doc.groups)]).toHaveLength(expected[0]);
        expect([...walkControls(doc)]).toHaveLength(expected[1]);
      }
      for (const c of walkControls(doc)) {
        if (!c.withdrawn && c.controls.length === 0 && key !== 'NIST80053') {
          expect(c.statement, `${key} ${c.id}`).not.toBe('');
        }
      }
      const out = renderOscalCatalog(doc);
      expect(firstDiff(comparable(out), comparable(source))).toBeUndefined();
      expectSchemaValid(validateCatalog, out);
    },
    60_000,
  );

  it('CRA: Annex I essential requirements are one control per requirement', () => {
    const { doc } = template('CRA');
    const annex = doc.groups.find((g) => g.id === 'Annex.I')!;
    expect(annex.groups.map((g) => [g.id, g.controls.length])).toEqual([
      ['Annex.I.Part.I', 14],
      ['Annex.I.Part.II', 8],
    ]);
    const a = findControl(doc, 'Annex.I.Part.I.2.a')!;
    expect(a.label).toBe('Annex I Part I (2)(a)');
    expect(a.statement).toContain('products with digital elements shall:');
    expect(a.statement).toContain('without known exploitable vulnerabilities');
    expect(findControl(doc, 'Annex.I.Part.II.1')!.statement).toContain(
      'software bill of materials',
    );
    expect(findControl(doc, 'Art.14')!.title).toBe('Reporting obligations of manufacturers');
    const de = template('CRADE').doc;
    expect(findControl(de, 'Annex.I.Part.I.2.a')!.label).toBe('Anhang I Teil I (2)a)');
  });

  it('GDPR, NIS 2 and BSIG: articles and sections with their text', () => {
    const gdpr = template('GDPR').doc;
    expect(findControl(gdpr, 'Art.32')).toMatchObject({
      label: 'Article 32',
      title: 'Security of processing',
    });
    const dsgvo = template('DSGVO').doc;
    expect(findControl(dsgvo, 'Art.32')).toMatchObject({
      label: 'Artikel 32',
      title: 'Sicherheit der Verarbeitung',
    });
    const nis2 = template('NIS2').doc;
    expect(findControl(nis2, 'Art.21')!.title).toBe('Cybersecurity risk-management measures');
    expect(findControl(nis2, 'Annex.I')!.statement).toMatch(/^\| Sector \| Subsector \|/);
    const bsig = template('BSIG2025').doc;
    const p30 = findControl(bsig, 'Par.30')!;
    expect(p30.label).toBe('§ 30');
    expect(p30.statement).toContain('- 2. Bewältigung von Sicherheitsvorfällen,');
    expect(findControl(bsig, 'Par.66-2')!.label).toBe('§ 66');
  });

  it('NIST CSF 2.0, SSDF, AI RMF and OWASP: identifiers, guidance and props', () => {
    const csf = template('NISTCSF2').doc;
    expect(csf.groups.map((g) => g.id)).toEqual(['GV', 'ID', 'PR', 'DE', 'RS', 'RC']);
    expect(findControl(csf, 'GV.OC-01')!.guidance).toContain('Implementation examples');
    expect(findControl(csf, 'ID.AM-06')).toBeUndefined(); // withdrawn since CSF 1.1
    expect(findControl(template('NISTSSDF').doc, 'PO.1.1')!.guidance).toContain('Example 1');
    const ai = template('NISTAIRMF').doc;
    expect(ai.groups.map((g) => g.id)).toEqual(['GOVERN', 'MAP', 'MEASURE', 'MANAGE']);
    expect(findControl(ai, 'GOVERN-1.1')).toMatchObject({ label: 'GOVERN 1.1' });
    expect(findControl(ai, 'GOVERN-1.1')!.guidance).toContain('Suggested actions');
    const asvs = template('OWASPASVS').doc;
    const v = findControl(asvs, 'V1.1.1')!;
    expect(v.statement).toMatch(/^Verify that/);
    expect(v.props).toContainEqual({ name: 'level', value: '2' });
    const llm = template('OWASPLLM10').doc;
    expect(findControl(llm, 'LLM01')).toMatchObject({
      label: 'LLM01:2025',
      title: 'Prompt Injection',
    });
    expect(findControl(llm, 'LLM01')!.guidance).toContain('Prevention and Mitigation Strategies');
  });
});

describe('SoA as OSCAL component definition (REQ-2.17)', () => {
  const soa: StatementOfApplicability = {
    project: { key: 'SHOP', name: 'Web shop', description: 'Online shop.' },
    generatedAt: '2026-12-15T10:00:00Z',
    catalogs: [
      {
        key: 'BSI',
        title: 'Anwenderkatalog Grundschutz++',
        revision: 2,
        controls: [
          {
            id: 'GC.1.1',
            label: 'GC.1.1',
            status: 'applicable',
            scope: 'requirements',
            requirements: ['REQ-1.2', 'REQ-1.3'],
            decision: 'ADR-4',
          },
          {
            id: 'GC.1.2',
            status: 'not_applicable',
            justification: 'No own data centre.\nHosting is outsourced.',
          },
          {
            id: 'GC.2.1',
            status: 'deviation',
            justification: 'Migration pending.',
            deviation: { owner: 'Alice Example', deadline: '2027-03-31', state: 'approved' },
          },
          { id: 'GC.2.2', status: 'unmapped' },
        ],
      },
      { key: 'EMPTY', title: 'No selected controls', revision: 1, controls: [] },
    ],
  };

  it('validates against the v1.2.3 component schema and carries status props (AC-2.17.1)', () => {
    const out = renderOscalComponentDefinition(soa);
    expectSchemaValid(validateComponent, out);
    const cd = out['component-definition'];
    expect(cd.metadata).toMatchObject({
      'oscal-version': '1.2.3',
      'last-modified': soa.generatedAt,
    });
    expect(cd.components).toHaveLength(1);
    const impls = cd.components[0]!['control-implementations'] as {
      source: string;
      'implemented-requirements': {
        'control-id': string;
        description: string;
        props: { name: string; ns: string; value: string }[];
      }[];
    }[];
    expect(impls).toHaveLength(1);
    expect(impls[0]!.source).toBe('urn:spechub:catalog:BSI:r2');
    const reqs = impls[0]!['implemented-requirements'];
    expect(reqs.map((r) => r['control-id'])).toEqual(['GC.1.1', 'GC.1.2', 'GC.2.1', 'GC.2.2']);
    const props = (i: number) =>
      reqs[i]!.props.filter((p) => p.ns === 'urn:spechub:oscal').map((p) => `${p.name}=${p.value}`);
    expect(props(0)).toEqual([
      'applicability=applicable',
      'scope=requirements',
      'requirement=REQ-1.2',
      'requirement=REQ-1.3',
      'decision=ADR-4',
    ]);
    expect(props(1)).toEqual([
      'applicability=not-applicable',
      'justification=No own data centre. Hosting is outsourced.',
    ]);
    expect(props(2)).toEqual([
      'applicability=deviation',
      'justification=Migration pending.',
      'deviation-owner=Alice Example',
      'deviation-deadline=2027-03-31',
      'deviation-state=approved',
    ]);
    expect(props(3)).toEqual(['applicability=unmapped']);
    expect(reqs[1]!.description).toBe(
      'Not applicable.\n\nNo own data centre.\nHosting is outsourced.',
    );
    expect(reqs[2]!.description).toMatch(/^Deviation until 2027-03-31\./);
  });

  it('derives stable UUIDs for components and implemented requirements', () => {
    const a = renderOscalComponentDefinition({
      ...soa,
      uuid: '11111111-2222-4333-8444-555555555555',
    });
    const b = renderOscalComponentDefinition({
      ...soa,
      uuid: '11111111-2222-4333-8444-555555555555',
    });
    expect(a).toEqual(b);
    expectSchemaValid(validateComponent, renderOscalComponentDefinition({ ...soa, catalogs: [] }));
  });
});
