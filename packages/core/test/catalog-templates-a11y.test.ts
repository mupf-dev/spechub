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
  expect(notice).toMatch(/retrieved 2026-12-15/);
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
    expect(sc!.statement).toMatch(/^The size of the target for pointer inputs is at least 24 by 24/);
    expect(sc!.statement).toContain('- **Spacing:** Undersized targets');
    // Notes are informative and left out.
    expect(sc!.statement).not.toContain('sliders, color pickers');
    expect(find(doc, 'SC.4.1.1')).toMatchObject({ withdrawn: true, statement: '' });
  });
});
