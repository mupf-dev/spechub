import { randomUUID } from 'node:crypto';
import { partToMarkdown } from './markdown.ts';
import {
  OSCAL_EXPORT_VERSION,
  type CatalogDocument,
  type ControlDoc,
  type GroupDoc,
  type OscalCatalog,
  type OscalPart,
  type OscalProp,
  type RenderCatalogMeta,
} from './types.ts';

type Obj = Record<string, unknown>;

/** Sets, replaces or removes the first prop matching `match` (source position is kept). */
function syncProp(
  props: OscalProp[],
  match: (p: OscalProp) => boolean,
  value: string | undefined,
  create: (value: string) => OscalProp,
  prepend: boolean,
): OscalProp[] {
  const i = props.findIndex(match);
  if (value === undefined) return i < 0 ? props : props.filter((_, j) => j !== i);
  if (i < 0) return prepend ? [create(value), ...props] : [...props, create(value)];
  if (props[i]!.value === value) return props;
  return props.map((p, j) => (j === i ? { ...p, value } : p));
}

/** The control's props reconciled with `label`, `withdrawn` and `altId`. */
function controlProps(c: ControlDoc): OscalProp[] {
  let props = c.props;
  props = syncProp(
    props,
    (p) => p.name === 'label' && p.class === undefined,
    c.label,
    (value) => ({ name: 'label', value }),
    true,
  );
  props = syncProp(
    props,
    (p) => p.name === 'status' && p.value === 'withdrawn',
    c.withdrawn ? 'withdrawn' : undefined,
    (value) => ({ name: 'status', value }),
    false,
  );
  props = syncProp(
    props,
    (p) => p.name === 'alt-identifier',
    c.altId,
    (value) => ({ name: 'alt-identifier', value }),
    false,
  );
  return props;
}

/**
 * Returns the original part when `markdown` still equals its flattening (passthrough of ids,
 * items and props), otherwise a new part with the Markdown as prose; null when empty.
 */
function textPart(
  original: OscalPart | undefined,
  markdown: string,
  name: string,
  id: string,
): OscalPart | null {
  if (markdown.trim() === '') return null;
  if (original && partToMarkdown(original) === markdown) return original;
  return { id: original?.id ?? id, name, prose: markdown };
}

/** The control's parts: passthrough parts with statement and guidance re-rendered. */
function controlParts(c: ControlDoc): OscalPart[] {
  const original = Array.isArray(c.extra?.parts) ? (c.extra.parts as OscalPart[]) : [];
  const si = original.findIndex((p) => p.name === 'statement');
  const gi = original.findIndex((p) => p.name === 'guidance');
  const statement = textPart(original[si], c.statement, 'statement', `${c.id}_smt`);
  const guidance = textPart(original[gi], c.guidance, 'guidance', `${c.id}_gdn`);
  const out: OscalPart[] = [];
  original.forEach((p, i) => {
    if (i === si) {
      if (statement) out.push(statement);
    } else if (i === gi) {
      if (guidance) out.push(guidance);
    } else out.push(p);
  });
  if (si < 0 && statement) out.unshift(statement);
  if (gi < 0 && guidance) out.splice(statement ? out.indexOf(statement) + 1 : 0, 0, guidance);
  return out;
}

const nonEmpty = <T>(key: string, list: readonly T[]): Obj =>
  list.length > 0 ? { [key]: list } : {};

function renderControl(c: ControlDoc): Obj {
  const { parts: _parts, params, ...rest } = c.extra ?? {};
  return {
    id: c.id,
    ...(c.class !== undefined ? { class: c.class } : {}),
    title: c.title,
    ...(params !== undefined ? { params } : {}),
    ...nonEmpty('props', controlProps(c)),
    ...nonEmpty('links', c.links),
    ...nonEmpty('parts', controlParts(c)),
    ...rest,
    ...nonEmpty('controls', c.controls.map(renderControl)),
  };
}

function renderGroup(g: GroupDoc): Obj {
  return {
    id: g.id,
    ...(g.class !== undefined ? { class: g.class } : {}),
    title: g.title,
    ...g.extra,
    ...nonEmpty('groups', g.groups.map(renderGroup)),
    ...nonEmpty('controls', g.controls.map(renderControl)),
  };
}

/**
 * Renders a `CatalogDocument` as an OSCAL catalog (`oscal-version` 1.2.3, ADR-24). Passthrough
 * fields are re-emitted unchanged; statement and guidance parts are re-emitted as imported as
 * long as their Markdown was not edited. The result shares passthrough values with `doc`.
 */
export function renderOscalCatalog(
  doc: CatalogDocument,
  meta: RenderCatalogMeta = {},
): OscalCatalog {
  const { metadata: extraMeta, ...extra } = doc.extra;
  const m = doc.metadata;
  return {
    catalog: {
      uuid: meta.uuid ?? randomUUID(),
      metadata: {
        title: meta.title ?? m.title,
        ...(m.published !== null ? { published: m.published } : {}),
        'last-modified': meta.lastModified ?? new Date().toISOString(),
        version: meta.version ?? m.version,
        'oscal-version': OSCAL_EXPORT_VERSION,
        ...(isObj(extraMeta) ? extraMeta : {}),
        ...nonEmpty('props', m.props),
        ...nonEmpty('links', m.links),
      },
      ...extra,
      ...nonEmpty('controls', doc.controls.map(renderControl)),
      ...nonEmpty('groups', doc.groups.map(renderGroup)),
    },
  };
}

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
