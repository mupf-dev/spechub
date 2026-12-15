import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { sql, type Transaction } from 'kysely';
import type { SystemActor } from '../actor.ts';
import { appendAudit, canonicalJson } from '../audit.ts';
import {
  catalogContentToDocument,
  diffCatalogContent,
  documentOrder,
  emptyCatalogContent,
  flattenCatalogDocument,
  type CatalogContent,
  type CatalogContentDiff,
} from '../catalog-model.ts';
import {
  catalogDocumentSchema,
  catalogSourceSchema,
  catalogUpdateSourceSchema,
  createCatalogSchema,
  importCatalogSchema,
  installCatalogTemplateSchema,
  previewCatalogImportSchema,
} from '../catalog-schemas.ts';
import { inTransaction, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { CatalogRow, CatalogSourceJson, Database } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { getDocument, webhookUrlProblem } from '../integrations/http.ts';
import { integrationSettings } from '../integrations/secrets.ts';
import { parseOscalCatalog } from '../oscal/parse.ts';
import { renderOscalCatalog } from '../oscal/render.ts';
import { SPECHUB_OSCAL_NS } from '../oscal/soa.ts';
import type { CatalogDocument, OscalLink, OscalProp } from '../oscal/types.ts';
import {
  assertCatalogPermission,
  buildCatalogRevisionView,
  catalogFor,
  catalogObjectId,
  catalogRevisionObjectId,
  catalogSnapshot,
  insertCatalogRevision,
  insertCatalogRow,
  latestApprovedCatalogNo,
  loadCatalogContent,
  loadCatalogRevision,
  selectCatalogRevision,
  type CatalogRevisionSelector,
  type CatalogRevisionView,
  type CatalogUpdateSourceView,
} from './catalogs.ts';
import { iso, parseInput } from './input.ts';
import { subscribedProjects as subscribedProjectsOf } from './compliance.ts';
import { workspaceIdOf } from './workspace.ts';

/**
 * OSCAL import and export of catalogs wired to the database (REQ-2.7, ADR-24), and catalog
 * update sources (REQ-2.8). The pure parse/render functions live in `oscal/`; this module
 * stores `CatalogDocument.extra` as the revision's `oscalExtra` and group/control `extra` per
 * item, so an unchanged import exports again as the source document (AC-2.7.1).
 */

type Trx = Transaction<Database>;

/** Maximum size of an uploaded or fetched OSCAL document (contract phase 7). */
export const MAX_OSCAL_BYTES = 64 * 1024 * 1024;

export type CatalogImportCounts = { groups: number; controls: number; withdrawn: number };

export type CatalogImportPreview = {
  title: string;
  version: string;
  oscalVersion: string;
  published: string | null;
  counts: CatalogImportCounts;
  /** The key a new catalog gets when none is given (free in this workspace). */
  suggestedKey: string;
  /** Key the import would use (`catalog` of the request or `suggestedKey`). */
  catalog: string;
  /** True when that catalog exists: the import creates a new draft revision there. */
  exists: boolean;
  /** SHA-256 of the document (JSON text as sent, or of the serialised JSON value). */
  sha256: string;
};

type PreparedImport = {
  document: CatalogDocument;
  content: CatalogContent;
  counts: CatalogImportCounts;
  sha256: string;
  /** `catalog.uuid` of the source (not stored, ADR-24; used for the key suggestion). */
  sourceUuid: string | null;
};

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** Parses and validates an OSCAL catalog (ADR-24) into storable flat content. */
function prepareImport(oscal: unknown, raw?: Buffer): PreparedImport {
  let value = oscal;
  let text: string | Buffer;
  if (raw) {
    text = raw;
    value = raw.toString('utf8');
  } else if (typeof oscal === 'string') {
    text = oscal;
  } else {
    text = JSON.stringify(oscal);
  }
  if (text.length > MAX_OSCAL_BYTES) {
    throw new DomainError('VALIDATION_FAILED', `oscal: document larger than 64 MiB.`, {
      hint: 'Split the catalog or remove back matter resources (embedded base64) before importing.',
      details: { issues: [{ path: 'oscal', message: 'Too large' }] },
    });
  }
  // Parse JSON text once here (invalid JSON is left to parseOscalCatalog for its error path),
  // so the source document's uuid is available for the key suggestion.
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      // parseOscalCatalog reports the syntax error with path `$`.
    }
  }
  const parsed = parseOscalCatalog(value);
  // The interchange shape has the same limits as documents sent to createCatalogRevision; the
  // parsed document itself is stored (not the schema output, which trims titles: AC-2.7.1).
  parseInput(catalogDocumentSchema, parsed);
  const document = parsed;
  const content = flattenCatalogDocument(document);
  return {
    document,
    content,
    counts: {
      groups: content.groups.length,
      controls: content.controls.length,
      withdrawn: content.controls.filter((x) => x.withdrawn).length,
    },
    sha256: sha256(text),
    sourceUuid: oscalUuidOf(value),
  };
}

/** `catalog.uuid` of a parsed OSCAL document (lower case), if any. */
function oscalUuidOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const cat = (value as { catalog?: unknown }).catalog;
  if (typeof cat !== 'object' || cat === null) return null;
  const uuid = (cat as { uuid?: unknown }).uuid;
  return typeof uuid === 'string' ? uuid.toLowerCase() : null;
}

/**
 * Well-known standards and the keys SpecHub uses for them (the template keys where a template
 * exists). Checked in order against the document title, so specific patterns come first.
 */
const KNOWN_STANDARDS: { pattern: RegExp; key: string }[] = [
  { pattern: /\bSP\s*800-53\b|\b800-53\s*Rev/i, key: 'NIST80053' },
  { pattern: /\bSP\s*800-171\b/i, key: 'NIST800171' },
  {
    pattern: /\bSP\s*800-218\b|\bSSDF\b|Secure Software Development Framework/i,
    key: 'NISTSSDF',
  },
  { pattern: /\bAI\s*RMF\b|AI Risk Management Framework/i, key: 'NISTAIRMF' },
  { pattern: /\bCybersecurity Framework\b|\bNIST\s+CSF\b/i, key: 'NISTCSF2' },
  { pattern: /Grundschutz/i, key: 'BSIGSPP' },
  { pattern: /\bBSI-Gesetz\b|\bBSIG\b/i, key: 'BSIG2025' },
  { pattern: /\b2024\/1689\b|\bAI Act\b|\bKI-Verordnung\b/i, key: 'EUAIACT' },
  { pattern: /Datenschutz-Grundverordnung|\bDSGVO\b/i, key: 'DSGVO' },
  { pattern: /\b2016\/679\b|\bGDPR\b|General Data Protection Regulation/i, key: 'GDPR' },
  { pattern: /\b2022\/2555\b|\bNIS\s*-?\s*2\b/i, key: 'NIS2' },
  { pattern: /\b2024\/2847\b|Cyber\s*Resilience|Cyberresilienz/i, key: 'CRA' },
  { pattern: /\b2022\/2554\b|\bDORA\b|Digital Operational Resilience/i, key: 'DORA' },
  { pattern: /\bASVS\b|Application Security Verification Standard/i, key: 'OWASPASVS' },
  { pattern: /\bOWASP\b.*\bLLM\b|\bLLM\b.*\bOWASP\b/i, key: 'OWASPLLM10' },
  { pattern: /\bWCAG\s*2\.2\b/i, key: 'WCAG22' },
  { pattern: /\bISO\/IEC\s*27001\b/i, key: 'ISO27001' },
  { pattern: /\bISO\/IEC\s*27002\b/i, key: 'ISO27002' },
  { pattern: /\bISO\/IEC\s*42001\b/i, key: 'ISO42001' },
  { pattern: /\bPCI\s*DSS\b/i, key: 'PCIDSS' },
  { pattern: /\bCIS\s+(Critical\s+Security\s+)?Controls\b/i, key: 'CISCONTROLS' },
  { pattern: /\bFedRAMP\b/i, key: 'FEDRAMP' },
  { pattern: /\bHIPAA\b/i, key: 'HIPAA' },
  { pattern: /\bSOC\s*2\b/i, key: 'SOC2' },
];

/** Words without meaning in a key: articles, prepositions and generic catalog words. */
const STOP_WORDS = new Set(
  [
    'a an and as at by for from in of on or the to with',
    'der des die das dem den ein eine einer fuer fur und von zu zur zum mit uber ueber',
    'catalog catalogue katalog control controls version edition rev revision oscal electronic',
  ]
    .join(' ')
    .split(' '),
);

/**
 * An acronym of the significant title words: words written in capitals (NIST, SP, ISMS) are
 * kept whole, numbers keep their digits, other words give their first letter; at most 10
 * characters (room for a counter). A single letter falls back to the first significant word,
 * nothing usable to `CATALOG`.
 */
export function catalogKeyFromTitle(title: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w.toLowerCase()));
  let key = '';
  for (const w of words) {
    if (/^[0-9]+$/.test(w) || (w.length >= 2 && w === w.toUpperCase())) key += w;
    else key += w[0]!;
  }
  key = key
    .toUpperCase()
    .replace(/^[0-9]+/, '')
    .slice(0, 10);
  if (key.length < 2) {
    const word = words.find((w) => /^[A-Za-z]/.test(w));
    key = word ? word.toUpperCase().slice(0, 10) : '';
  }
  if (!/^[A-Z][A-Z0-9]{1,11}$/.test(key)) key = 'CATALOG';
  return key;
}

const normTitle = (t: string) => t.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The key to suggest for an imported document, before it is made free in the workspace: the
 * key of a shipped template with the same OSCAL uuid or title, else the key of a well-known
 * standard named in the title, else an acronym of the title.
 */
export function suggestCatalogKey(document: CatalogDocument, sourceUuid?: string | null): string {
  const title = document.metadata.title;
  const n = normTitle(title);
  for (const t of templateIdentities()) {
    if ((sourceUuid && t.uuid === sourceUuid) || t.titles.includes(n)) return t.key;
  }
  for (const s of KNOWN_STANDARDS) if (s.pattern.test(title)) return s.key;
  return catalogKeyFromTitle(title);
}

async function freeCatalogKey(db: Db | Trx, workspaceId: string, base: string): Promise<string> {
  const rows = await db
    .selectFrom('catalogs')
    .select('key')
    .where('workspace_id', '=', workspaceId)
    .where('key', 'like', `${base}%`)
    .execute();
  const taken = new Set(rows.map((r) => r.key));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const k = `${base.slice(0, 12 - String(i).length)}${i}`;
    if (!taken.has(k)) return k;
  }
  throw new DomainError('CONFLICT', `No free catalog key for ${base}.`, {
    hint: 'Give the catalog key explicitly.',
  });
}

/** Source of a new catalog: defaults, then the OSCAL metadata, then the given fields. */
function sourceFor(
  doc: CatalogDocument,
  given: Partial<CatalogSourceJson> | undefined,
): CatalogSourceJson {
  const published = doc.metadata.published;
  return {
    publisher: '',
    url: null,
    edition: doc.metadata.version.slice(0, 200),
    publishedAt: published ? published.slice(0, 40) : null,
    licence: '',
    attribution: '',
    textRestricted: false,
    ...Object.fromEntries(Object.entries(given ?? {}).filter(([, v]) => v !== undefined)),
  };
}

/** Without writing: what an import of this document would create. Compliance managers. */
export async function previewCatalogImport(
  ctx: ServiceContext,
  input: unknown,
): Promise<CatalogImportPreview> {
  const data = parseInput(previewCatalogImportSchema, input);
  await assertCatalogPermission(ctx, 'catalog.edit', null);
  const p = prepareImport(data.oscal);
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  const suggestedKey = await freeCatalogKey(
    ctx.db,
    ws,
    suggestCatalogKey(p.document, p.sourceUuid),
  );
  const key = data.catalog ?? suggestedKey;
  const exists = await ctx.db
    .selectFrom('catalogs')
    .select('id')
    .where('workspace_id', '=', ws)
    .where('key', '=', key)
    .executeTakeFirst();
  return {
    title: p.document.metadata.title,
    version: p.document.metadata.version,
    oscalVersion: p.document.metadata.oscalVersion,
    published: p.document.metadata.published,
    counts: p.counts,
    suggestedKey,
    catalog: key,
    exists: exists !== undefined,
    sha256: p.sha256,
  };
}

type ImportTarget = {
  /** Existing or new catalog key; absent: derived from the title. */
  catalog?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  source?: Partial<CatalogSourceJson> | undefined;
  note?: string | undefined;
  /** Set by template installation: the catalog must not exist yet. */
  template?: string | undefined;
};

/** Shared by importCatalog and installCatalogTemplate: one transaction, one audit entry. */
async function importPrepared(
  ctx: ServiceContext,
  p: PreparedImport,
  t: ImportTarget,
): Promise<CatalogRevisionView> {
  return inTransaction(ctx.db, async (trx) => {
    const tctx = { ...ctx, db: trx };
    await assertCatalogPermission(tctx, 'catalog.edit', null);
    const ws = await workspaceIdOf(trx, ctx.actor);
    const key =
      t.catalog ?? (await freeCatalogKey(trx, ws, suggestCatalogKey(p.document, p.sourceUuid)));
    let catalog = await trx
      .selectFrom('catalogs')
      .selectAll()
      .where('workspace_id', '=', ws)
      .where('key', '=', key)
      .forUpdate()
      .executeTakeFirst();
    const created = catalog === undefined;
    if (catalog && t.template) {
      throw new DomainError('CONFLICT', `Catalog ${key} already exists.`, {
        hint: 'Install the template under another key ({ "catalog": "OTHERKEY" }), or import the template document into the existing catalog as a new draft.',
        details: { catalog: key },
      });
    }
    if (!catalog) {
      const data = parseInput(createCatalogSchema, {
        key,
        title: (t.title ?? p.document.metadata.title).trim().slice(0, 300) || key,
        description: t.description ?? '',
        kind: 'external',
        source: sourceFor(p.document, t.source),
      });
      catalog = await insertCatalogRow(trx, ws, data, ctx.actor.displayName);
    } else {
      await assertCatalogPermission(tctx, 'catalog.edit', catalog);
    }
    if (catalog.source.textRestricted && hasControlText(p.content)) {
      throw new DomainError(
        'VALIDATION_FAILED',
        `Catalog ${key} is text-restricted (licensed standard): the document contains control text.`,
        {
          hint: 'Import a skeleton without statement and guidance; add licensed text by editing the draft in this instance (ADR-19).',
        },
      );
    }
    const note =
      t.note ??
      (t.template
        ? `Installed from template ${t.template}`
        : `Imported from OSCAL: ${p.document.metadata.title} (version ${p.document.metadata.version})`
      ).slice(0, 5000);
    const ins = await insertCatalogRevision(trx, catalog, ctx.actor, p.content, { note });
    const view = await buildCatalogRevisionView(trx, ins.catalog, ins.row, { content: false });
    const { groups: _g, controls: _c, ...summary } = view;
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'catalog.imported',
      objectType: 'catalog_revision',
      objectId: catalogRevisionObjectId(key, ins.row.number),
      after: {
        ...summary,
        catalogCreated: created,
        ...(created && { catalogView: catalogSnapshot(catalog) }),
        ...(t.template && { template: t.template }),
        oscal: {
          title: p.document.metadata.title,
          version: p.document.metadata.version,
          oscalVersion: p.document.metadata.oscalVersion,
          sha256: p.sha256,
        },
      },
      requestId: ctx.requestId,
    });
    return view;
  });
}

/**
 * Imports an OSCAL catalog (REQ-2.7): into an existing catalog as a new draft revision based on
 * the latest approved one, or into a new catalog (key given or derived from the title; source
 * edition and date from the OSCAL metadata). Compliance managers only. One audit entry
 * `catalog.imported`. Returns the draft without content (`counts` has the sizes).
 */
export async function importCatalog(
  ctx: ServiceContext,
  input: unknown,
): Promise<CatalogRevisionView> {
  const data = parseInput(importCatalogSchema, input);
  // Fail with FORBIDDEN before spending time on a large document.
  await assertCatalogPermission(ctx, 'catalog.edit', null);
  const p = prepareImport(data.oscal);
  return importPrepared(ctx, p, {
    catalog: data.catalog,
    title: data.title,
    description: data.description,
    source: data.source as Partial<CatalogSourceJson> | undefined,
    note: data.note,
  });
}

// ---------------------------------------------------------------------------------------------
// Export

export type CatalogExportFormat = 'oscal' | 'markdown';
export type CatalogExport = {
  catalog: string;
  revision: number;
  format: CatalogExportFormat;
  contentType: string;
  filename: string;
  body: string;
};

function hasControlText(c: CatalogContent): boolean {
  return c.controls.some((x) => x.statement.trim() !== '' || x.guidance.trim() !== '');
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Source and licence attribution of the catalog in the OSCAL metadata (REQ-2.9): props
 * `source-licence` and `source-attribution` in the SpecHub namespace and a `source` link,
 * only for fields that are set (an import without source exports unchanged, AC-2.7.1).
 */
function withAttribution(doc: CatalogDocument, source: CatalogSourceJson): CatalogDocument {
  const props: OscalProp[] = doc.metadata.props.filter(
    (p) =>
      !(
        p.ns === SPECHUB_OSCAL_NS &&
        (p.name === 'source-licence' || p.name === 'source-attribution')
      ),
  );
  const licence = oneLine(source.licence ?? '');
  const attribution = oneLine(source.attribution ?? '');
  if (licence) props.push({ name: 'source-licence', ns: SPECHUB_OSCAL_NS, value: licence });
  if (attribution)
    props.push({ name: 'source-attribution', ns: SPECHUB_OSCAL_NS, value: attribution });
  let links: OscalLink[] = doc.metadata.links;
  if (source.url && !links.some((l) => l.href === source.url)) {
    links = [...links, { href: source.url, rel: 'source' }];
  }
  return { ...doc, metadata: { ...doc.metadata, props, links } };
}

/** Markdown rendering of a catalog revision with source and licence (REQ-2.9). */
function catalogMarkdown(
  catalog: CatalogRow,
  number: number,
  status: string,
  content: CatalogContent,
): string {
  const s = catalog.source;
  const out: string[] = [`# ${catalog.title}`, ''];
  out.push(`Catalog ${catalog.key}, revision ${number} (${status}).`);
  const src = [
    s.publisher && `Publisher: ${s.publisher}`,
    s.edition && `Edition: ${s.edition}`,
    s.publishedAt && `Published: ${s.publishedAt}`,
    s.url && `Source: <${s.url}>`,
    s.licence && `Licence: ${s.licence}`,
    s.attribution && `Attribution: ${s.attribution}`,
  ].filter(Boolean);
  if (src.length) out.push('', ...src.map((l) => `> ${l}  `));
  if (catalog.description) out.push('', catalog.description);
  const ordered = documentOrder(content);
  const groupDepth = new Map<string, number>();
  const controlsByGroup = new Map<string | null, typeof ordered.controls>();
  for (const x of ordered.controls) {
    const list = controlsByGroup.get(x.groupId) ?? [];
    list.push(x);
    controlsByGroup.set(x.groupId, list);
  }
  const controlBlock = (x: (typeof ordered.controls)[number], depth: number) => {
    const head = '#'.repeat(Math.min(6, depth));
    const label = x.label ? `${x.label} ` : '';
    out.push('', `${head} ${label}${x.title}${x.withdrawn ? ' (withdrawn)' : ''}`, '');
    out.push(`ID: \`${x.id}\``);
    if (x.statement) out.push('', x.statement);
    if (x.guidance) out.push('', '**Guidance**', '', x.guidance);
  };
  const emitControls = (groupId: string | null, depth: number) => {
    for (const x of controlsByGroup.get(groupId) ?? []) {
      let d = depth;
      for (let p = x.parentControlId; p;) {
        d++;
        p = content.controls.find((c) => c.id === p)?.parentControlId ?? null;
      }
      controlBlock(x, d);
    }
  };
  emitControls(null, 2);
  for (const g of ordered.groups) {
    const depth = g.parentId ? (groupDepth.get(g.parentId) ?? 2) + 1 : 2;
    groupDepth.set(g.id, depth);
    out.push('', `${'#'.repeat(Math.min(6, depth))} ${g.title}`, '', `Group: \`${g.id}\``);
    emitControls(g.id, depth + 1);
  }
  return `${out.join('\n')}\n`;
}

/**
 * Exports a revision (default: the latest approved one) as OSCAL catalog JSON (`oscal-version`
 * 1.2.3, ADR-24) or Markdown, with source and licence attribution (REQ-2.9). `asTemplate`:
 * text-restricted catalogs (ISO skeletons, ADR-19) refuse to export control text.
 */
export async function exportCatalog(
  ctx: ServiceContext,
  key: string,
  revision: CatalogRevisionSelector = 'approved',
  format: CatalogExportFormat = 'oscal',
  opts: { asTemplate?: boolean | undefined } = {},
): Promise<CatalogExport> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  const r = await selectCatalogRevision(ctx.db, catalog, revision);
  const content = await loadCatalogContent(ctx.db, r);
  if (opts.asTemplate && catalog.source.textRestricted && hasControlText(content)) {
    const ids = content.controls
      .filter((x) => x.statement.trim() !== '' || x.guidance.trim() !== '')
      .map((x) => x.id);
    throw new DomainError(
      'CONFLICT',
      `Catalog ${key} is text-restricted: ${ids.length} control(s) contain licensed text that must not be exported as a template.`,
      {
        hint: 'Export without asTemplate for internal use, or remove statement and guidance from the controls first (ADR-19).',
        details: { controls: ids.slice(0, 50) },
      },
    );
  }
  const base = `${key}-r${r.number}`;
  if (format === 'markdown') {
    return {
      catalog: key,
      revision: r.number,
      format,
      contentType: 'text/markdown; charset=utf-8',
      filename: `${base}.md`,
      body: catalogMarkdown(catalog, r.number, r.status, content),
    };
  }
  const doc = withAttribution(catalogContentToDocument(content), catalog.source);
  const lastModified = (r.approved_at ?? r.created_at).toISOString();
  const oscal = renderOscalCatalog(doc, { lastModified });
  return {
    catalog: key,
    revision: r.number,
    format,
    contentType: 'application/json; charset=utf-8',
    filename: `${base}.oscal.json`,
    body: `${JSON.stringify(oscal, null, 2)}\n`,
  };
}

// ---------------------------------------------------------------------------------------------
// Update sources (REQ-2.8)

/** Fetches the document of an update source; injectable for tests. */
export type CatalogFetcher = (url: string) => Promise<Buffer>;

export type CatalogUpdateCheck = {
  catalog: string;
  changed: boolean;
  /** The draft revision created by this check. */
  revision?: number;
  status: string;
  summary?: CatalogContentDiff['summary'];
};

/** Actor of scheduled update checks (audit, revision author). */
export const CATALOG_UPDATE_ACTOR: SystemActor = {
  kind: 'system',
  displayName: 'SpecHub catalog update check',
};

const FETCH_TIMEOUT_MS = 60_000;

/** The default fetcher: SSRF guard as webhooks, 64 MiB, no redirects. */
export const defaultCatalogFetcher: CatalogFetcher = (url) =>
  getDocument(url, {
    timeoutMs: FETCH_TIMEOUT_MS,
    allowPrivate: integrationSettings().allowPrivate === true,
    maxBytes: MAX_OSCAL_BYTES,
  });

function assertUpdateUrl(raw: string): void {
  const allowPrivate = integrationSettings().allowPrivate === true;
  const problem =
    webhookUrlProblem(raw, allowPrivate) ??
    (!allowPrivate && !raw.toLowerCase().startsWith('https://') ? 'only https URLs' : null);
  if (problem) {
    throw new DomainError('VALIDATION_FAILED', `url: ${problem}.`, {
      hint:
        problem === 'host not in OUTBOUND_ALLOWED_HOSTS'
          ? 'The operator restricts outgoing requests to the hosts in OUTBOUND_ALLOWED_HOSTS; ask them to add this host.'
          : 'Use a public https URL of an OSCAL catalog JSON document.',
      details: { issues: [{ path: 'url', message: problem }] },
    });
  }
}

async function updateSourceView(
  db: Db | Trx,
  catalogId: string,
): Promise<(CatalogUpdateSourceView & { version: number }) | null> {
  const s = await db
    .selectFrom('catalog_update_sources')
    .selectAll()
    .where('catalog_id', '=', catalogId)
    .executeTakeFirst();
  if (!s) return null;
  return {
    kind: s.kind,
    url: s.url,
    format: s.format,
    interval: s.check_interval,
    lastCheckedAt: iso(s.last_checked_at),
    lastStatus: s.last_status,
    version: s.version,
  };
}

/** Links a catalog to an update source (compliance managers). Audited `catalog.update_source_set`. */
export async function setCatalogUpdateSource(
  ctx: ServiceContext,
  key: string,
  input: unknown,
): Promise<CatalogUpdateSourceView> {
  const data = parseInput(catalogUpdateSourceSchema, input);
  assertUpdateUrl(data.url);
  return inTransaction(ctx.db, async (trx) => {
    const { catalog } = await catalogFor({ ...ctx, db: trx }, key, 'catalog.edit', true);
    const before = await updateSourceView(trx, catalog.id);
    const now = new Date();
    const sameUrl = before?.url === data.url;
    await trx
      .insertInto('catalog_update_sources')
      .values({
        catalog_id: catalog.id,
        kind: data.kind,
        url: data.url,
        format: data.format,
        check_interval: data.interval,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc.column('catalog_id').doUpdateSet({
          kind: data.kind,
          url: data.url,
          format: data.format,
          check_interval: data.interval,
          updated_at: now,
          version: sql`catalog_update_sources.version + 1`,
          // A new URL starts over: the first check compares with the approved content.
          ...(!sameUrl && { last_sha256: null, last_checked_at: null, last_status: null }),
        }),
      )
      .execute();
    const after = (await updateSourceView(trx, catalog.id))!;
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'catalog.update_source_set',
      objectType: 'catalog',
      objectId: catalogObjectId(key),
      before,
      after,
      requestId: ctx.requestId,
    });
    const { version: _v, ...view } = after;
    return view;
  });
}

/** Removes the update source of a catalog (compliance managers). */
export async function removeCatalogUpdateSource(ctx: ServiceContext, key: string): Promise<void> {
  await inTransaction(ctx.db, async (trx) => {
    const { catalog } = await catalogFor({ ...ctx, db: trx }, key, 'catalog.edit', true);
    const before = await updateSourceView(trx, catalog.id);
    if (!before) {
      throw new DomainError('NOT_FOUND', `Catalog ${key} has no update source.`);
    }
    await trx.deleteFrom('catalog_update_sources').where('catalog_id', '=', catalog.id).execute();
    await appendAudit(trx, ctx.actor, {
      projectId: null,
      action: 'catalog.update_source_removed',
      objectType: 'catalog',
      objectId: catalogObjectId(key),
      before,
      requestId: ctx.requestId,
    });
  });
}

/** Projects subscribed to a catalog (`catalog_subscriptions`, milestone 2). */
async function subscribedProjects(
  trx: Trx,
  catalogId: string,
): Promise<{ id: string; key: string }[]> {
  return (await subscribedProjectsOf(trx, catalogId)).map((p) => ({
    id: p.projectId,
    key: p.projectKey,
  }));
}

/**
 * Runs the check of one catalog's update source: fetches the document (outside of any
 * transaction), and when its SHA-256 differs from the last seen one and the content differs
 * from the latest approved revision, creates exactly one draft revision based on it (author:
 * the system), stores the diff summary in the audit entry and emits
 * `catalog.update_available` to subscribed projects. At most one open update draft per
 * catalog; nothing is ever approved (AC-2.8.1). One audit entry `catalog.update_checked`.
 */
async function runUpdateCheck(
  db: Db,
  actor: ServiceContext['actor'] | SystemActor,
  catalogId: string,
  opts: {
    fetch?: CatalogFetcher | undefined;
    now?: Date | undefined;
    requestId?: string | undefined;
  },
): Promise<CatalogUpdateCheck> {
  const now = opts.now ?? new Date();
  const src = await db
    .selectFrom('catalog_update_sources as s')
    .innerJoin('catalogs as c', 'c.id', 's.catalog_id')
    .select(['s.url', 'c.key'])
    .where('s.catalog_id', '=', catalogId)
    .executeTakeFirst();
  if (!src) throw new DomainError('NOT_FOUND', 'The catalog has no update source.');
  let raw: Buffer | null = null;
  let fetchError: string | null = null;
  try {
    raw = await (opts.fetch ?? defaultCatalogFetcher)(src.url);
  } catch (e) {
    fetchError = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  return inTransaction(db, async (trx) => {
    const catalog = await trx
      .selectFrom('catalogs')
      .selectAll()
      .where('id', '=', catalogId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const source = await trx
      .selectFrom('catalog_update_sources')
      .selectAll()
      .where('catalog_id', '=', catalogId)
      .forUpdate()
      .executeTakeFirst();
    if (!source) throw new DomainError('NOT_FOUND', `Catalog ${catalog.key} has no update source.`);
    const key = catalog.key;
    const finish = async (
      result: CatalogUpdateCheck,
      set: { last_sha256?: string },
      extra: Record<string, unknown> = {},
    ) => {
      await trx
        .updateTable('catalog_update_sources')
        .set({ last_checked_at: now, last_status: result.status.slice(0, 500), ...set })
        .where('catalog_id', '=', catalogId)
        .execute();
      await appendAudit(trx, actor, {
        projectId: null,
        action: 'catalog.update_checked',
        objectType: result.revision ? 'catalog_revision' : 'catalog',
        objectId: result.revision
          ? catalogRevisionObjectId(key, result.revision)
          : catalogObjectId(key),
        after: { url: source.url, checkedAt: now.toISOString(), ...result, ...extra },
        requestId: opts.requestId,
      });
      return result;
    };
    if (raw === null) {
      return finish({ catalog: key, changed: false, status: `error: ${fetchError}` }, {});
    }
    const digest = sha256(raw);
    if (digest === source.last_sha256) {
      return finish({ catalog: key, changed: false, status: 'unchanged' }, {});
    }
    let p: PreparedImport;
    try {
      p = prepareImport(undefined, raw);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return finish(
        { catalog: key, changed: false, status: `error: ${msg.slice(0, 300)}` },
        {},
        {
          sha256: digest,
        },
      );
    }
    const open = await trx
      .selectFrom('catalog_revisions')
      .select('number')
      .where('catalog_id', '=', catalogId)
      .where('author_kind', '=', 'system')
      .where('status', 'in', ['draft', 'in_review'])
      .orderBy('number', 'desc')
      .executeTakeFirst();
    if (open) {
      // Not remembered as seen: once the open draft is decided, the next check proposes again.
      return finish(
        {
          catalog: key,
          changed: false,
          status: `pending: update draft revision ${open.number} is still open`,
        },
        {},
        { sha256: digest },
      );
    }
    const latest = await latestApprovedCatalogNo(trx, catalogId);
    const base =
      latest === null
        ? emptyCatalogContent()
        : await loadCatalogContent(trx, await loadCatalogRevision(trx, catalog, latest));
    const diff = diffCatalogContent(base, p.content);
    if (latest !== null && sameContent(base, p.content)) {
      return finish(
        { catalog: key, changed: false, status: 'unchanged content' },
        { last_sha256: digest },
        { sha256: digest },
      );
    }
    const ins = await insertCatalogRevision(trx, catalog, CATALOG_UPDATE_ACTOR, p.content, {
      note: `Update from ${source.url} (${p.document.metadata.title}, version ${p.document.metadata.version}); review the diff against revision ${latest ?? 'none'}.`.slice(
        0,
        5000,
      ),
    });
    const n = ins.row.number;
    const projects = await subscribedProjects(trx, catalogId);
    for (const project of projects) {
      await trx
        .insertInto('domain_events')
        .values({
          project_id: project.id,
          type: 'catalog.update_available',
          payload: JSON.stringify({
            project,
            actor: { kind: 'system', label: CATALOG_UPDATE_ACTOR.displayName },
            data: {
              catalog: key,
              revision: n,
              basedOn: latest,
              version: p.document.metadata.version,
              summary: diff.summary,
            },
          }),
        })
        .execute();
    }
    return finish(
      {
        catalog: key,
        changed: true,
        revision: n,
        status: `draft revision ${n} created`,
        summary: diff.summary,
      },
      { last_sha256: digest },
      {
        sha256: digest,
        basedOn: latest,
        version: p.document.metadata.version,
        counts: p.counts,
        // The diff (IDs and changed fields; the texts: GET …/diff?from=&to=).
        changes: {
          groups: diff.groups.map((g) => ({ id: g.id, change: g.change })),
          controls: diff.controls.map((x) => ({
            id: x.id,
            previousId: x.previousId,
            change: x.change,
            fields: x.fields,
          })),
        },
        notifiedProjects: projects.map((x) => x.key),
      },
    );
  });
}

/** Same content incl. props, links and passthrough (key order of JSON values ignored). */
function sameContent(a: CatalogContent, b: CatalogContent): boolean {
  const norm = (c: CatalogContent) => {
    const o = documentOrder(c);
    return canonicalJson({
      metadata: c.metadata,
      oscalExtra: c.oscalExtra ?? null,
      groups: o.groups.map((g) => ({ ...g, extra: g.extra ?? null })),
      controls: o.controls.map((x) => ({ ...x, extra: x.extra ?? null })),
    });
  };
  return norm(a) === norm(b);
}

/** Checks a catalog's update source now (compliance managers; REST "check now"). */
export async function checkCatalogUpdate(
  ctx: ServiceContext,
  key: string,
  opts: { fetch?: CatalogFetcher; now?: Date } = {},
): Promise<CatalogUpdateCheck> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.edit');
  return runUpdateCheck(ctx.db, ctx.actor, catalog.id, { ...opts, requestId: ctx.requestId });
}

const INTERVAL_MS = { daily: 24 * 3600_000, weekly: 7 * 24 * 3600_000 } as const;

/**
 * Scheduled run (server process): checks every update source that is due (`daily`/`weekly`
 * since the last check). Each source is claimed with a conditional update first, so several
 * instances never check the same source twice. Errors are recorded per source.
 */
export async function runCatalogUpdateChecks(
  db: Db,
  opts: { now?: Date; fetch?: CatalogFetcher } = {},
): Promise<{ checked: number; changed: number; failed: number }> {
  const now = opts.now ?? new Date();
  const due = await db
    .selectFrom('catalog_update_sources')
    .select(['catalog_id', 'check_interval', 'last_checked_at'])
    .execute();
  let checked = 0;
  let changed = 0;
  let failed = 0;
  for (const s of due) {
    const threshold = new Date(now.getTime() - INTERVAL_MS[s.check_interval]);
    if (s.last_checked_at && s.last_checked_at > threshold) continue;
    const claim = await db
      .updateTable('catalog_update_sources')
      .set({ last_checked_at: now })
      .where('catalog_id', '=', s.catalog_id)
      .where((eb) =>
        s.last_checked_at === null
          ? eb('last_checked_at', 'is', null)
          : eb('last_checked_at', '=', s.last_checked_at),
      )
      .executeTakeFirst();
    if (Number(claim.numUpdatedRows) !== 1) continue;
    checked++;
    try {
      const r = await runUpdateCheck(db, CATALOG_UPDATE_ACTOR, s.catalog_id, opts);
      if (r.changed) changed++;
      if (r.status.startsWith('error')) failed++;
    } catch {
      failed++;
    }
  }
  return { checked, changed, failed };
}

export type CatalogUpdateWorker = { stop(): Promise<void> };

/** Starts the interval job (default hourly; sources are checked daily or weekly). */
export function startCatalogUpdateWorker(
  db: Db,
  opts: {
    intervalMs?: number;
    fetch?: CatalogFetcher;
    log?: (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;
  } = {},
): CatalogUpdateWorker {
  let running: Promise<void> | null = null;
  let stopped = false;
  const tick = () => {
    if (running || stopped) return;
    running = runCatalogUpdateChecks(db, opts.fetch ? { fetch: opts.fetch } : {})
      .then((r) => {
        if (r.checked > 0) opts.log?.('info', 'catalog update check', r);
      })
      .catch((err: unknown) =>
        opts.log?.('error', 'catalog update check failed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      )
      .finally(() => {
        running = null;
      });
  };
  const timer = setInterval(tick, opts.intervalMs ?? 3600_000);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}

/** The update source of a catalog with its ETag version (for If-Match in REST). */
export async function getCatalogUpdateSource(
  ctx: ServiceContext,
  key: string,
): Promise<CatalogUpdateSourceView | null> {
  const { catalog } = await catalogFor(ctx, key, 'catalog.read');
  const v = await updateSourceView(ctx.db, catalog.id);
  if (!v) return null;
  const { version: _v, ...view } = v;
  return view;
}

// ---------------------------------------------------------------------------------------------
// Templates (REQ-2.9, ADR-19, SpecHub ADR-29)

export type CatalogTemplateView = {
  key: string;
  title: string;
  description: string;
  language: string;
  /** Source, edition, licence and attribution; becomes the catalog's source on installation. */
  source: CatalogSourceJson;
  /** The template's NOTICE.md (source, licence, attribution) as Markdown. */
  notice: string;
  /** A catalog with the template key exists in this workspace. */
  installed: boolean;
};

type TemplateManifest = Omit<CatalogTemplateView, 'notice' | 'installed'>;

const TEMPLATE_DIR = new URL('../../templates/catalogs/', import.meta.url);
let templateCache: { manifest: TemplateManifest; notice: string; dir: URL }[] | null = null;

function loadTemplates(): { manifest: TemplateManifest; notice: string; dir: URL }[] {
  if (templateCache) return templateCache;
  const list: { manifest: TemplateManifest; notice: string; dir: URL }[] = [];
  for (const entry of readdirSync(TEMPLATE_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = new URL(`${entry.name}/`, TEMPLATE_DIR);
    const raw = JSON.parse(readFileSync(new URL('template.json', dir), 'utf8')) as TemplateManifest;
    const manifest: TemplateManifest = {
      key: raw.key,
      title: raw.title,
      description: raw.description,
      language: raw.language,
      source: parseInput(catalogSourceSchema, raw.source) as CatalogSourceJson,
    };
    if (manifest.key !== entry.name) {
      throw new Error(
        `Catalog template ${entry.name}: key ${manifest.key} must equal the directory`,
      );
    }
    list.push({ manifest, notice: readFileSync(new URL('NOTICE.md', dir), 'utf8'), dir });
  }
  list.sort((a, b) => a.manifest.key.localeCompare(b.manifest.key));
  templateCache = list;
  return list;
}

type TemplateIdentity = { key: string; uuid: string | null; titles: string[] };
let templateIdentityCache: TemplateIdentity[] | null = null;

/**
 * OSCAL uuid and titles (template title and document title, normalised) of every shipped
 * template, read once per process for the import key suggestion.
 */
function templateIdentities(): TemplateIdentity[] {
  if (templateIdentityCache) return templateIdentityCache;
  templateIdentityCache = loadTemplates().map((t) => {
    const titles = [normTitle(t.manifest.title)];
    let uuid: string | null = null;
    try {
      const doc = JSON.parse(
        gunzipSync(readFileSync(new URL('catalog.json.gz', t.dir))).toString('utf8'),
      ) as { catalog?: { metadata?: { title?: unknown } } };
      uuid = oscalUuidOf(doc);
      const title = doc.catalog?.metadata?.title;
      if (typeof title === 'string') titles.push(normTitle(title));
    } catch {
      // A broken template fails its own tests; here it only means no match by uuid or title.
    }
    return { key: t.manifest.key, uuid, titles };
  });
  return templateIdentityCache;
}

/** The shipped catalog templates (every human of the workspace; agents with a catalog scope). */
export async function listCatalogTemplates(ctx: ServiceContext): Promise<CatalogTemplateView[]> {
  await assertCatalogPermission(ctx, 'catalog.read', null);
  const ws = await workspaceIdOf(ctx.db, ctx.actor);
  const templates = loadTemplates();
  const existing = templates.length
    ? await ctx.db
        .selectFrom('catalogs')
        .select('key')
        .where('workspace_id', '=', ws)
        .where(
          'key',
          'in',
          templates.map((t) => t.manifest.key),
        )
        .execute()
    : [];
  const keys = new Set(existing.map((r) => r.key));
  return templates.map((t) => ({
    ...t.manifest,
    notice: t.notice,
    installed: keys.has(t.manifest.key),
  }));
}

/**
 * Installs a template (compliance managers): creates the catalog (key = template key or the
 * given one) with source and licence of the template and a draft revision 1 to review and
 * approve. Never runs automatically (no seeding). Audited `catalog.imported` with `template`.
 */
export async function installCatalogTemplate(
  ctx: ServiceContext,
  templateKey: string,
  input: unknown = {},
): Promise<CatalogRevisionView> {
  const data = parseInput(installCatalogTemplateSchema, input ?? {});
  const t = loadTemplates().find((x) => x.manifest.key === templateKey);
  if (!t) {
    throw new DomainError('NOT_FOUND', `Catalog template ${templateKey} not found`, {
      hint: 'List the templates (GET /api/v1/catalogs/templates) for valid keys.',
    });
  }
  await assertCatalogPermission(ctx, 'catalog.edit', null);
  const raw = gunzipSync(readFileSync(new URL('catalog.json.gz', t.dir)));
  const p = prepareImport(undefined, raw);
  if (t.manifest.source.textRestricted && hasControlText(p.content)) {
    throw new Error(`Catalog template ${templateKey} is text-restricted but contains control text`);
  }
  return importPrepared(ctx, p, {
    catalog: data.catalog ?? t.manifest.key,
    title: t.manifest.title,
    description: t.manifest.description,
    source: t.manifest.source,
    template: t.manifest.key,
  });
}
