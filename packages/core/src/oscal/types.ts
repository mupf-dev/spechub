/**
 * OSCAL-independent interchange shape of a catalog (phase 7 contract, ADR-24) and the loose
 * OSCAL types the pure parse/render functions work with.
 *
 * Modelled: metadata (title, version, last-modified, published, links, props), groups (nested;
 * id, class, title), controls (nested; id, class, title, label, statement and guidance as
 * Markdown, links, props, withdrawn, alt-identifier). Everything else is opaque passthrough
 * in `extra` and is re-emitted unchanged.
 */

/** OSCAL version written by every export (ADR-24). */
export const OSCAL_EXPORT_VERSION = '1.2.3';

/** OSCAL property. Unknown OSCAL fields (`uuid`, `group`, `remarks`) are kept as they are. */
export interface OscalProp {
  name: string;
  value: string;
  ns?: string;
  class?: string;
  [key: string]: unknown;
}

/** OSCAL link. */
export interface OscalLink {
  href: string;
  rel?: string;
  text?: string;
  [key: string]: unknown;
}

/** OSCAL part (statement, guidance, item, assessment parts …). */
export interface OscalPart {
  id?: string;
  name: string;
  ns?: string;
  class?: string;
  title?: string;
  props?: OscalProp[];
  prose?: string;
  parts?: OscalPart[];
  links?: OscalLink[];
  [key: string]: unknown;
}

/** OSCAL parameter (only the fields used to render insertions are typed). */
export interface OscalParam {
  id: string;
  label?: string;
  values?: string[];
  select?: { 'how-many'?: string; choice?: string[] };
  [key: string]: unknown;
}

export interface CatalogMetadataDoc {
  title: string;
  /** `metadata.version`; for BSI a timestamp that is used as edition. */
  version: string;
  /** `metadata.last-modified` of the imported document. */
  lastModified: string | null;
  published: string | null;
  /** `metadata.oscal-version` of the imported document (export always writes 1.2.3). */
  oscalVersion: string;
  props: OscalProp[];
  links: OscalLink[];
}

export interface ControlDoc {
  id: string;
  class?: string;
  /** Display label: the `label` prop without class (`AC-1`); undefined when there is none. */
  label?: string;
  title: string;
  /** Statement part flattened to Markdown ('' when there is none). */
  statement: string;
  /** Guidance part flattened to Markdown ('' when there is none). */
  guidance: string;
  /**
   * All OSCAL props of the control in source order, including the ones mirrored into `label`,
   * `withdrawn` and `altId`; rendering reconciles them with those fields.
   */
  props: OscalProp[];
  links: OscalLink[];
  /** `status` prop `withdrawn`. */
  withdrawn: boolean;
  /** `alt-identifier` prop (BSI: a UUID), the secondary match key between editions. */
  altId?: string;
  controls: ControlDoc[];
  /**
   * Opaque OSCAL fields of the control (`params`, `parts` incl. the original statement and
   * guidance parts, `remarks`, …), re-emitted unchanged.
   */
  extra?: Record<string, unknown>;
}

export interface GroupDoc {
  id: string;
  class?: string;
  title: string;
  groups: GroupDoc[];
  controls: ControlDoc[];
  /** Opaque OSCAL fields of the group (`props`, `parts`, `params`, `links`, …). */
  extra?: Record<string, unknown>;
}

export interface CatalogDocument {
  metadata: CatalogMetadataDoc;
  groups: GroupDoc[];
  /** Controls directly below the catalog (outside of any group). */
  controls: ControlDoc[];
  /**
   * Opaque catalog-level OSCAL fields (`back-matter`, `params`, …); unmodelled metadata fields
   * (`roles`, `parties`, `remarks`, …) are kept under `extra.metadata`. Stored as the revision's
   * `oscalExtra`. The source document's `uuid` is not kept: every export gets a fresh one.
   */
  extra: Record<string, unknown>;
}

/** OSCAL catalog document as written by `renderOscalCatalog` (loosely typed). */
export interface OscalCatalog {
  catalog: {
    uuid: string;
    metadata: Record<string, unknown> & {
      title: string;
      'last-modified': string;
      version: string;
      'oscal-version': string;
    };
    groups?: Record<string, unknown>[];
    controls?: Record<string, unknown>[];
    [key: string]: unknown;
  };
}

/** Options of `renderOscalCatalog`. */
export interface RenderCatalogMeta {
  /** Document UUID; a random v4 UUID when omitted. */
  uuid?: string;
  /** `metadata.last-modified`; the current time when omitted. */
  lastModified?: string;
  /** Overrides `metadata.version` (e.g. the SpecHub revision). */
  version?: string;
  /** Overrides `metadata.title`. */
  title?: string;
}
