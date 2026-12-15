import { createHash, randomUUID } from 'node:crypto';
import { OSCAL_EXPORT_VERSION, type OscalProp } from './types.ts';

/** Namespace of SpecHub's props in OSCAL exports (ADR-24). */
export const SPECHUB_OSCAL_NS = 'urn:spechub:oscal';

/** Applicability of one subscribed control; `unmapped` when there is no applicability row. */
export type SoaControlStatus = 'applicable' | 'not_applicable' | 'deviation' | 'unmapped';

export interface SoaControl {
  /** Control ID in the catalog (`ac-2.1`, `GC.1.1`). */
  id: string;
  label?: string;
  title?: string;
  status: SoaControlStatus;
  /** Only for `applicable`. */
  scope?: 'requirements' | 'project' | null;
  /** Mapped requirement IDs (`REQ-1.2`). */
  requirements?: string[];
  justification?: string | null;
  /** Linked decision (`ADR-3`). */
  decision?: string | null;
  deviation?: {
    /** Display name or e-mail of the owner. */
    owner: string;
    /** `YYYY-MM-DD`. */
    deadline: string;
    state?: 'proposed' | 'approved' | 'overdue' | 'closed';
  } | null;
}

export interface SoaCatalog {
  key: string;
  title: string;
  /** Subscribed (approved) revision number. */
  revision: number;
  /**
   * URI reference of the catalog for `control-implementation.source` (e.g. the catalog's
   * export URL); defaults to `urn:spechub:catalog:<KEY>:r<revision>`.
   */
  source?: string;
  controls: SoaControl[];
}

/** Plain input of the SoA OSCAL export (REQ-2.17); assembled by the compliance service. */
export interface StatementOfApplicability {
  project: { key: string; name: string; description?: string };
  /** ISO timestamp, used as `metadata.last-modified`. */
  generatedAt: string;
  /** `metadata.version`; defaults to `generatedAt`. */
  version?: string;
  /** Document UUID; random when omitted. All other UUIDs are derived deterministically. */
  uuid?: string;
  catalogs: SoaCatalog[];
}

/** OSCAL component definition as written by `renderOscalComponentDefinition` (loosely typed). */
export interface OscalComponentDefinition {
  'component-definition': {
    uuid: string;
    metadata: { title: string; 'last-modified': string; version: string; 'oscal-version': string };
    components: Record<string, unknown>[];
  };
}

/** UUID v5 (SHA-1, RFC 9562) in SpecHub's namespace: stable UUIDs for repeated exports. */
function uuidV5(name: string): string {
  const ns = Buffer.from('3d0c6f8e4b2a4c1d9e7f5a6b8c9d0e1f', 'hex');
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
  const b = hash.subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** OSCAL prop values are single-line strings without leading/trailing whitespace. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

function prop(name: string, value: string | null | undefined): OscalProp[] {
  const v = value == null ? '' : oneLine(value);
  return v === '' ? [] : [{ name, ns: SPECHUB_OSCAL_NS, value: v }];
}

const statusText: Record<SoaControlStatus, string> = {
  applicable: 'Applicable',
  not_applicable: 'Not applicable',
  deviation: 'Deviation',
  unmapped: 'Not yet assessed',
};

function description(c: SoaControl): string {
  const parts = [statusText[c.status]];
  if (c.status === 'applicable') {
    parts[0] += c.scope === 'project' ? ' (project-wide)' : '';
    if (c.requirements && c.requirements.length > 0) {
      parts.push(`Mapped requirements: ${c.requirements.join(', ')}.`);
    }
  }
  if (c.deviation) parts[0] += ` until ${c.deviation.deadline}`;
  parts[0] += '.';
  if (c.justification && c.justification.trim() !== '') parts.push(c.justification.trim());
  return parts.join('\n\n');
}

function implementedRequirement(
  project: string,
  cat: SoaCatalog,
  c: SoaControl,
): Record<string, unknown> {
  const props: OscalProp[] = [
    ...prop('applicability', c.status.replace('_', '-')),
    ...(c.status === 'applicable' ? prop('scope', c.scope ?? 'requirements') : []),
    ...(c.requirements ?? []).flatMap((r) => prop('requirement', r)),
    ...prop('justification', c.justification),
    ...prop('decision', c.decision),
    ...prop('deviation-owner', c.deviation?.owner),
    ...prop('deviation-deadline', c.deviation?.deadline),
    ...prop('deviation-state', c.deviation?.state),
  ];
  return {
    uuid: uuidV5(`${project}/${cat.key}/r${cat.revision}/${c.id}`),
    'control-id': c.id,
    description: description(c),
    props,
  };
}

/**
 * Renders a statement of applicability as an OSCAL component definition (REQ-2.17, ADR-24):
 * one component per project, one control implementation per subscribed catalog revision,
 * one implemented requirement per control; SpecHub fields are props in `urn:spechub:oscal`.
 */
export function renderOscalComponentDefinition(
  soa: StatementOfApplicability,
): OscalComponentDefinition {
  const p = soa.project;
  const implementations = soa.catalogs
    .filter((cat) => cat.controls.length > 0)
    .map((cat) => ({
      uuid: uuidV5(`${p.key}/${cat.key}/r${cat.revision}`),
      source: cat.source ?? `urn:spechub:catalog:${cat.key}:r${cat.revision}`,
      description: `Statement of applicability of ${p.key} for catalog ${cat.key} (${oneLine(cat.title)}), revision ${cat.revision}.`,
      props: [...prop('catalog', cat.key), ...prop('catalog-revision', String(cat.revision))],
      'implemented-requirements': cat.controls.map((c) => implementedRequirement(p.key, cat, c)),
    }));
  const component: Record<string, unknown> = {
    uuid: uuidV5(`project/${p.key}`),
    type: 'software',
    title: `${p.key} – ${oneLine(p.name)}`,
    description:
      p.description && p.description.trim() !== ''
        ? p.description.trim()
        : `SpecHub project ${p.key}.`,
    props: prop('project', p.key),
    ...(implementations.length > 0 ? { 'control-implementations': implementations } : {}),
  };
  return {
    'component-definition': {
      uuid: soa.uuid ?? randomUUID(),
      metadata: {
        title: `Statement of applicability – ${p.key}`,
        'last-modified': soa.generatedAt,
        version: soa.version ?? soa.generatedAt,
        'oscal-version': OSCAL_EXPORT_VERSION,
      },
      components: [component],
    },
  };
}
