import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import {
  parseOscalCatalog,
  renderOscalCatalog,
  type CatalogDocument,
  type ControlDoc,
  type GroupDoc,
} from '../src/index.ts';

/**
 * Shipped catalog templates of batch 3 (accessibility and secure coding): every template
 * parses, round-trips through the renderer unchanged and validates against the OSCAL v1.2.3
 * catalog schema; source, licence and NOTICE are present (REQ-2.9, ADR-19, ADR-24).
 */

const require = createRequire(import.meta.url);
const addFormats = require('ajv-formats') as (ajv: Ajv) => Ajv;
const ajv = new Ajv({ strict: false, allErrors: false });
addFormats(ajv);
const validateCatalog = ajv.compile(
  JSON.parse(
    readFileSync(new URL('./fixtures/oscal/oscal_catalog_schema.json', import.meta.url), 'utf8'),
  ) as object,
);

const dir = (key: string) => new URL(`../templates/catalogs/${key}/`, import.meta.url);
const readCatalog = (key: string): unknown =>
  JSON.parse(gunzipSync(readFileSync(new URL('catalog.json.gz', dir(key)))).toString('utf8'));
const readManifest = (key: string) =>
  JSON.parse(readFileSync(new URL('template.json', dir(key)), 'utf8')) as {
    key: string;
    language: string;
    source: Record<string, unknown>;
  };
const readNotice = (key: string) => readFileSync(new URL('NOTICE.md', dir(key)), 'utf8');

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

function comparable(doc: unknown): unknown {
  const copy = structuredClone(doc) as { catalog: Record<string, unknown> };
  delete copy.catalog.uuid;
  const meta = copy.catalog.metadata as Record<string, unknown>;
  delete meta['last-modified'];
  delete meta['oscal-version'];
  return normalise(copy);
}

function* walkGroups(groups: readonly GroupDoc[]): Generator<GroupDoc> {
  for (const g of groups) {
    yield g;
    yield* walkGroups(g.groups);
  }
}

function* walkControls(doc: CatalogDocument): Generator<ControlDoc> {
  function* inner(cs: readonly ControlDoc[]): Generator<ControlDoc> {
    for (const c of cs) {
      yield c;
      yield* inner(c.controls);
    }
  }
  yield* inner(doc.controls);
  for (const g of walkGroups(doc.groups)) yield* inner(g.controls);
}

const find = (doc: CatalogDocument, id: string) => [...walkControls(doc)].find((c) => c.id === id);
const prop = (c: ControlDoc | undefined, name: string) =>
  c?.props.find((p) => p.name === name)?.value;

function expectTemplate(key: string, licence: RegExp) {
  const source = readCatalog(key);
  const doc = parseOscalCatalog(source);
  const out = renderOscalCatalog(doc);
  expect(comparable(out)).toEqual(comparable(source));
  const ok = validateCatalog(out);
  expect(ok ? [] : validateCatalog.errors?.slice(0, 5)).toEqual([]);
  expect(validateCatalog(source)).toBe(true);
  const manifest = readManifest(key);
  expect(manifest.key).toBe(key);
  expect(manifest.source).toMatchObject({ textRestricted: false });
  expect(manifest.source.url).toMatch(/^https:\/\//);
  expect(manifest.source.licence).toMatch(licence);
  expect(manifest.source.attribution).not.toBe('');
  const notice = readNotice(key);
  expect(notice).toMatch(/SHA-256/);
  expect(notice).toMatch(/retrieved\s+2026-12-15/);
  expect(notice).toMatch(licence);
  for (const c of walkControls(doc)) {
    if (!c.withdrawn) expect(c.statement, c.id).not.toBe('');
  }
  return doc;
}

describe('catalog template WCAG22', () => {
  it('has 4 principles, 13 guidelines and 87 success criteria with levels', () => {
    const doc = expectTemplate('WCAG22', /W3C Document License/);
    expect(doc.metadata).toMatchObject({
      title: 'Web Content Accessibility Guidelines (WCAG) 2.2',
      version: 'W3C Recommendation 12 December 2024',
    });
    expect(doc.groups.map((g) => g.title)).toEqual([
      'Perceivable',
      'Operable',
      'Understandable',
      'Robust',
    ]);
    expect([...walkGroups(doc.groups)]).toHaveLength(17);
    const controls = [...walkControls(doc)];
    expect(controls).toHaveLength(87);
    const levels = controls.map((c) => prop(c, 'conformance-level') ?? 'withdrawn');
    expect(levels.filter((l) => l === 'A')).toHaveLength(31);
    expect(levels.filter((l) => l === 'AA')).toHaveLength(24);
    expect(levels.filter((l) => l === 'AAA')).toHaveLength(31);
    const sc = find(doc, 'SC.2.5.8');
    expect(sc).toMatchObject({ label: '2.5.8', title: 'Target Size (Minimum)' });
    expect(prop(sc, 'conformance-level')).toBe('AA');
    expect(sc!.statement).toMatch(
      /^The size of the target for pointer inputs is at least 24 by 24/,
    );
    expect(sc!.statement).toContain('- **Spacing:** Undersized targets');
    // Notes are informative and left out.
    expect(sc!.statement).not.toContain('sliders, color pickers');
    expect(find(doc, 'SC.4.1.1')).toMatchObject({ withdrawn: true, statement: '' });
  });
});

describe('catalog template OWASPSCP', () => {
  it('has 14 sections and 218 practices', () => {
    const doc = expectTemplate('OWASPSCP', /CC BY-SA 4\.0/);
    expect(doc.groups.map((g) => g.id)).toEqual(
      Array.from({ length: 14 }, (_, i) => `SCP.2.${i + 1}`),
    );
    expect(doc.groups[0]!.title).toBe('Input validation');
    expect(doc.groups[13]!.title).toBe('General coding practices');
    expect([...walkControls(doc)]).toHaveLength(218);
    expect(find(doc, 'SCP.2.1.1')).toMatchObject({
      label: '2.1.1',
      statement: 'Conduct all input validation on a trusted system (server side not client side)',
    });
    // Wrapped lines are joined, Markdown quote escapes removed, long titles shortened.
    const cookie = find(doc, 'SCP.2.4.20')!;
    expect(cookie.statement).toBe(
      "Set cookies with the HttpOnly attribute, unless you specifically require client-side scripts within your application to read or set a cookie's value",
    );
    expect(cookie.title).toMatch(/^Set cookies with the HttpOnly attribute.* …$/);
  });
});

const officialWork = /§ 5 Abs\. 1\s+UrhG/;

describe('catalog templates BFSG, BFSGV, BITV20 (gesetze-im-internet.de)', () => {
  it('BFSG: 10 divisions, 40 sections and 4 annexes', () => {
    const doc = expectTemplate('BFSG', officialWork);
    expect(doc.metadata.version).toBe(
      'BGBl I 2021, 2970; Stand: Zuletzt geändert durch Art. 32 G v. 6.5.2024 I Nr. 149',
    );
    expect(doc.groups.map((g) => g.id)).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `Abschnitt.${i + 1}`),
      'Anlagen',
    ]);
    expect([...walkControls(doc)]).toHaveLength(44);
    const p3 = find(doc, 'Par.3');
    expect(p3).toMatchObject({ label: '§ 3', title: 'Barrierefreiheit, Verordnungsermächtigung' });
    expect(p3!.statement).toMatch(/^\(1\) Produkte, die ein Wirtschaftsakteur/);
    expect(p3!.statement).toContain('- 1\\. die Gestaltung und Herstellung der Produkte');
    expect(find(doc, 'Par.5a')!.label).toBe('§ 5a');
    expect(find(doc, 'Anlage.1')!.statement).toContain('    - aa) Startseite (Home)');
    expect(JSON.stringify(readCatalog('BFSG'))).not.toMatch(/Textnachweis|\(Fundstelle:/);
  });

  it('BFSGV: 22 sections as catalog-level controls', () => {
    const doc = expectTemplate('BFSGV', officialWork);
    expect(doc.groups).toEqual([]);
    expect(doc.controls.map((c) => c.id)).toEqual(
      Array.from({ length: 22 }, (_, i) => `Par.${i + 1}`),
    );
    const p6 = find(doc, 'Par.6');
    expect(p6!.title).toBe(
      'Anforderungen an Gestaltung von Benutzerschnittstelle und Funktionalität von Produkten',
    );
    expect(p6!.statement).toContain('- 9\\. das Auslösen fotosensitiver Anfälle vermeiden,');
  });

  it('BITV20: 11 sections, Anlage 1 repealed, Anlage 2 with the sign language rules', () => {
    const doc = expectTemplate('BITV20', officialWork);
    expect(doc.controls.map((c) => c.id)).toEqual([
      'Par.1',
      'Par.2',
      'Par.2a',
      ...Array.from({ length: 8 }, (_, i) => `Par.${i + 3}`),
    ]);
    expect(find(doc, 'Anlage.1')).toMatchObject({ withdrawn: true, statement: '' });
    const a2 = find(doc, 'Anlage.2')!;
    expect(a2.statement).toMatch(/^\*\*Teil 1\*\*/);
    expect(a2.statement).toContain(
      '![](https://www.gesetze-im-internet.de/normengrafiken/bgbl1_2011/j1843_0010.jpg)',
    );
    expect(find(doc, 'Par.3')!.statement).toContain(
      'wahrnehmbar, bedienbar, verständlich und robust',
    );
  });
});
