import { DomainError } from '../errors.ts';
import { labelOf, partToMarkdown } from './markdown.ts';
import type {
  CatalogDocument,
  CatalogMetadataDoc,
  ControlDoc,
  GroupDoc,
  OscalLink,
  OscalPart,
  OscalProp,
} from './types.ts';

/** Imported `oscal-version`s: 1.0.0 to 1.2.x (ADR-24). */
const supportedVersion = /^1\.[0-2]\.\d+$/;

const versionHint =
  'SpecHub imports OSCAL catalogs with oscal-version 1.0.0 to 1.2.x (ADR-24); convert the document to OSCAL 1.2.3 first.';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(path: string, message: string, hint?: string): never {
  throw new DomainError('VALIDATION_FAILED', `${path}: ${message}`, {
    hint: hint ?? 'Import a resolved OSCAL catalog in JSON format (oscal-version 1.0.0 to 1.2.x).',
    details: { issues: [{ path, message }] },
  });
}

function str(o: Obj, key: string, path: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v.trim() === '')
    fail(`${path}.${key}`, 'expected a non-empty string');
  return v;
}

function optStr(o: Obj, key: string, path: string): string | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') fail(`${path}.${key}`, 'expected a string');
  return v;
}

function arr(o: Obj, key: string, path: string): unknown[] {
  const v = o[key];
  if (v === undefined) return [];
  if (!Array.isArray(v)) fail(`${path}.${key}`, 'expected an array');
  return v;
}

function objects(o: Obj, key: string, path: string): Obj[] {
  return arr(o, key, path).map((v, i) => {
    if (!isObj(v)) fail(`${path}.${key}[${i}]`, 'expected an object');
    return v;
  });
}

function props(o: Obj, path: string): OscalProp[] {
  return objects(o, 'props', path).map((p, i) => {
    const at = `${path}.props[${i}]`;
    str(p, 'name', at);
    if (typeof p.value !== 'string') fail(`${at}.value`, 'expected a string');
    return p as OscalProp;
  });
}

function links(o: Obj, path: string): OscalLink[] {
  return objects(o, 'links', path).map((l, i) => {
    str(l, 'href', `${path}.links[${i}]`);
    return l as OscalLink;
  });
}

function parts(o: Obj, path: string): OscalPart[] {
  return objects(o, 'parts', path).map((p, i) => {
    const at = `${path}.parts[${i}]`;
    str(p, 'name', at);
    optStr(p, 'prose', at);
    optStr(p, 'title', at);
    props(p, at);
    parts(p, at);
    return p as OscalPart;
  });
}

/** Returns the keys of `o` that are not modelled, or undefined when there are none. */
function rest(o: Obj, modelled: readonly string[]): Obj | undefined {
  const out: Obj = {};
  let any = false;
  for (const [k, v] of Object.entries(o)) {
    if (modelled.includes(k)) continue;
    out[k] = v;
    any = true;
  }
  return any ? out : undefined;
}

class IdRegistry {
  private readonly seen = new Map<string, string>();
  add(id: string, path: string): void {
    const first = this.seen.get(id);
    if (first !== undefined) {
      throw new DomainError(
        'CONFLICT',
        `Duplicate ID "${id}" at ${path} (first used at ${first})`,
        {
          hint: 'Group and control IDs must be unique within a catalog.',
          details: { id, path, firstPath: first },
        },
      );
    }
    this.seen.set(id, path);
  }
}

const controlKeys = ['id', 'class', 'title', 'props', 'links', 'controls'] as const;
const groupKeys = ['id', 'class', 'title', 'groups', 'controls'] as const;
const metadataKeys = [
  'title',
  'version',
  'last-modified',
  'published',
  'oscal-version',
  'props',
  'links',
] as const;

function parseControl(c: Obj, path: string, ids: IdRegistry): ControlDoc {
  const id = str(c, 'id', path);
  ids.add(id, path);
  const cls = optStr(c, 'class', path);
  const ps = props(c, path);
  const ls = links(c, path);
  const allParts = parts(c, path);
  const statement = allParts.find((p) => p.name === 'statement');
  const guidance = allParts.find((p) => p.name === 'guidance');
  const label = labelOf(ps);
  const altId = ps.find((p) => p.name === 'alt-identifier')?.value;
  const extra = rest(c, controlKeys);
  return {
    id,
    ...(cls !== undefined ? { class: cls } : {}),
    ...(label !== undefined ? { label } : {}),
    title: str(c, 'title', path),
    statement: statement ? partToMarkdown(statement) : '',
    guidance: guidance ? partToMarkdown(guidance) : '',
    props: ps,
    links: ls,
    withdrawn: ps.some((p) => p.name === 'status' && p.value === 'withdrawn'),
    ...(altId !== undefined ? { altId } : {}),
    controls: objects(c, 'controls', path).map((s, i) =>
      parseControl(s, `${path}.controls[${i}]`, ids),
    ),
    ...(extra ? { extra } : {}),
  };
}

function parseGroup(g: Obj, path: string, ids: IdRegistry): GroupDoc {
  if (g.id === undefined) {
    fail(`${path}.id`, 'group without id', 'SpecHub needs an id on every OSCAL group; add one.');
  }
  const id = str(g, 'id', path);
  ids.add(id, path);
  const cls = optStr(g, 'class', path);
  // Validate passthrough parts/props for clear errors; they stay opaque.
  props(g, path);
  parts(g, path);
  const extra = rest(g, groupKeys);
  return {
    id,
    ...(cls !== undefined ? { class: cls } : {}),
    title: str(g, 'title', path),
    groups: objects(g, 'groups', path).map((s, i) => parseGroup(s, `${path}.groups[${i}]`, ids)),
    controls: objects(g, 'controls', path).map((s, i) =>
      parseControl(s, `${path}.controls[${i}]`, ids),
    ),
    ...(extra ? { extra } : {}),
  };
}

function parseMetadata(m: Obj, path: string): CatalogMetadataDoc {
  const oscalVersion = m['oscal-version'];
  if (typeof oscalVersion !== 'string') {
    fail(`${path}.oscal-version`, 'missing', versionHint);
  }
  if (!supportedVersion.test(oscalVersion)) {
    fail(`${path}.oscal-version`, `unsupported OSCAL version ${oscalVersion}`, versionHint);
  }
  return {
    title: str(m, 'title', path),
    version: str(m, 'version', path),
    lastModified: optStr(m, 'last-modified', path) ?? null,
    published: optStr(m, 'published', path) ?? null,
    oscalVersion,
    props: props(m, path),
    links: links(m, path),
  };
}

/**
 * Parses an OSCAL catalog (JSON value or JSON text) into a `CatalogDocument` (ADR-24).
 * Throws VALIDATION_FAILED with the JSON path and a hint, CONFLICT for duplicate IDs.
 * Passthrough values in `extra` share structure with the input.
 */
export function parseOscalCatalog(json: unknown): CatalogDocument {
  let root = json;
  if (typeof root === 'string') {
    try {
      root = JSON.parse(root) as unknown;
    } catch (e) {
      fail('$', `invalid JSON: ${(e as Error).message}`);
    }
  }
  if (!isObj(root)) fail('$', 'expected a JSON object with a "catalog" property');
  const cat = root.catalog;
  if (!isObj(cat)) {
    if ('profile' in root) {
      fail('$', 'OSCAL profiles are not supported', 'Resolve the profile into a catalog first.');
    }
    fail('$.catalog', 'not an OSCAL catalog (missing "catalog" object)');
  }
  const path = '$.catalog';
  const meta = cat.metadata;
  if (!isObj(meta)) fail(`${path}.metadata`, 'expected an object');
  const metadata = parseMetadata(meta, `${path}.metadata`);
  const ids = new IdRegistry();
  const groups = objects(cat, 'groups', path).map((g, i) =>
    parseGroup(g, `${path}.groups[${i}]`, ids),
  );
  const controls = objects(cat, 'controls', path).map((c, i) =>
    parseControl(c, `${path}.controls[${i}]`, ids),
  );
  const extra = rest(cat, ['uuid', 'metadata', 'groups', 'controls']) ?? {};
  const extraMeta = rest(meta, metadataKeys);
  if (extraMeta) extra.metadata = extraMeta;
  return { metadata, groups, controls, extra };
}
