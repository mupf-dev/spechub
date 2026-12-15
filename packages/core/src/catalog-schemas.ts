import { z } from 'zod';
import { agentScopeSchema, MAX_MANDATE_DAYS } from './schemas.ts';

/** Input schemas for compliance catalogs (SPEC-2, docs/contracts/phase7.md), shared by REST and MCP. */

export const catalogKeySchema = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9]{1,11}$/,
    'Catalog key: 2–12 characters, A–Z and 0–9, starting with a letter',
  );

/** Group and control IDs (OSCAL token): `ac-2.1`, `Art.13`, `A.8.24`, `GC.1.1`. */
export const catalogItemIdSchema = z
  .string()
  .max(100)
  .regex(
    /^[\p{L}_][\p{L}\p{N}._-]*$/u,
    'ID: letters, digits, ".", "_" and "-", starting with a letter or "_"',
  );

export const workspaceRoleSchema = z.enum(['compliance_manager']);

export const workspaceSettingsSchema = z.strictObject({
  catalogApprovalMode: z
    .enum(['team', 'solo'])
    .optional()
    .describe('solo: one approval, the author may approve, override of open points (REQ-2.14)'),
  catalogRequiredApprovals: z.number().int().min(1).max(10).optional(),
  catalogChatDecisions: z
    .enum(['off', 'confirm', 'delegation'])
    .optional()
    .describe(
      'Catalog approvals decided in a chat with an agent (REQ-2.15); delegation only in solo mode',
    ),
  mfaRequired: z
    .enum(['off', 'admins', 'all'])
    .optional()
    .describe(
      'Second factor required for local accounts: nobody, workspace admins or all (REQ-1.33)',
    ),
});

export const catalogSourceSchema = z.strictObject({
  publisher: z.string().trim().max(2000).default(''),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .nullable()
    .default(null),
  edition: z.string().trim().max(200).default(''),
  publishedAt: z.string().trim().max(40).nullable().default(null),
  licence: z.string().trim().max(500).default(''),
  attribution: z.string().trim().max(5000).default(''),
  textRestricted: z
    .boolean()
    .default(false)
    .describe('Licensed text (e.g. ISO): templates and template exports carry no control text'),
});

export const createCatalogSchema = z.strictObject({
  key: catalogKeySchema,
  title: z.string().trim().min(1).max(300),
  description: z.string().max(20000).default(''),
  kind: z.enum(['external', 'internal']).default('internal'),
  source: catalogSourceSchema.default({
    publisher: '',
    url: null,
    edition: '',
    publishedAt: null,
    licence: '',
    attribution: '',
    textRestricted: false,
  }),
});

export const updateCatalogSchema = z.strictObject({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(20000).optional(),
  kind: z.enum(['external', 'internal']).optional(),
  source: z
    .strictObject({
      publisher: z.string().trim().max(2000).optional(),
      url: z
        .url({ protocol: /^https?$/ })
        .max(2000)
        .nullable()
        .optional(),
      edition: z.string().trim().max(200).optional(),
      publishedAt: z.string().trim().max(40).nullable().optional(),
      licence: z.string().trim().max(500).optional(),
      attribution: z.string().trim().max(5000).optional(),
      textRestricted: z.boolean().optional(),
    })
    .optional()
    .describe('Fields to change; others stay'),
});

const catalogText = z.string().max(100000);
export const catalogPropSchema = z.looseObject({
  name: z.string().min(1).max(200),
  value: z.string().max(5000),
});
export const catalogLinkSchema = z.looseObject({ href: z.string().min(1).max(2000) });
const props = z.array(catalogPropSchema).max(200);
const links = z.array(catalogLinkSchema).max(200);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const title = z.string().trim().min(1).max(500);

/** Revision metadata; the shape of `CatalogDocument.metadata` (oscal/types.ts) is accepted. */
export const catalogMetadataSchema = z.strictObject({
  title: z.string().trim().max(500).optional(),
  version: z.string().trim().max(200).optional(),
  published: z.string().trim().max(40).nullable().optional(),
  lastModified: z.string().trim().max(40).nullable().optional(),
  oscalVersion: z.string().trim().max(40).optional(),
  props: props.optional(),
  links: links.optional(),
});

/**
 * Targeted edits of a catalog draft (REST, MCP `propose_catalog_change`). Applied in order to
 * the content of the base revision; IDs stay unique per revision (AC-2.1.1).
 */
export const catalogEditSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('set_metadata'),
    title: z.string().trim().max(500).optional(),
    version: z.string().trim().max(200).optional(),
    published: z.string().trim().max(40).optional(),
    lastModified: z.string().trim().max(40).optional(),
  }),
  z.strictObject({
    op: z.literal('add_group'),
    id: catalogItemIdSchema,
    parentId: catalogItemIdSchema.nullable().optional().describe('Parent group; null = top level'),
    class: optionalText(200),
    title,
  }),
  z.strictObject({
    op: z.literal('update_group'),
    id: catalogItemIdSchema,
    class: optionalText(200),
    title: title.optional(),
  }),
  z.strictObject({ op: z.literal('remove_group'), id: catalogItemIdSchema }),
  z.strictObject({
    op: z.literal('add_control'),
    id: catalogItemIdSchema,
    groupId: catalogItemIdSchema.nullable().optional().describe('Group of a top-level control'),
    parentControlId: catalogItemIdSchema
      .nullable()
      .optional()
      .describe('Parent control of an enhancement / sub-control (inherits its group)'),
    label: optionalText(200),
    class: optionalText(200),
    title,
    statement: catalogText.default(''),
    guidance: catalogText.default(''),
    props: props.default([]),
    links: links.default([]),
    withdrawn: z.boolean().default(false),
    altId: optionalText(200),
  }),
  z.strictObject({
    op: z.literal('update_control'),
    id: catalogItemIdSchema,
    label: optionalText(200),
    class: optionalText(200),
    title: title.optional(),
    statement: catalogText.optional(),
    guidance: catalogText.optional(),
    props: props.optional(),
    links: links.optional(),
    withdrawn: z.boolean().optional(),
    altId: optionalText(200),
  }),
  z.strictObject({ op: z.literal('remove_control'), id: catalogItemIdSchema }),
  z.strictObject({
    op: z.literal('move_control'),
    id: catalogItemIdSchema,
    groupId: catalogItemIdSchema.nullable().optional(),
    parentControlId: catalogItemIdSchema.nullable().optional(),
    before: catalogItemIdSchema.optional().describe('Sibling to insert before; default: the end'),
  }),
]);
export const catalogEditsSchema = z.array(catalogEditSchema).min(1).max(500);

/** The OSCAL-independent interchange shape of a catalog (ADR-24), nested; input form. */
export type ControlDocInput = {
  id: string;
  class?: string | null | undefined;
  label?: string | null | undefined;
  title: string;
  statement?: string | undefined;
  guidance?: string | undefined;
  props?: z.input<typeof catalogPropSchema>[] | undefined;
  links?: z.input<typeof catalogLinkSchema>[] | undefined;
  withdrawn?: boolean | undefined;
  altId?: string | null | undefined;
  controls?: ControlDocInput[] | undefined;
  extra?: unknown;
};
export type GroupDocInput = {
  id: string;
  class?: string | null | undefined;
  title: string;
  groups?: GroupDocInput[] | undefined;
  controls?: ControlDocInput[] | undefined;
  extra?: unknown;
};
const controlDocSchema: z.ZodType<ControlDocInput> = z.lazy(() =>
  z.strictObject({
    id: catalogItemIdSchema,
    class: optionalText(200),
    label: optionalText(200),
    title,
    statement: catalogText.optional(),
    guidance: catalogText.optional(),
    props: props.optional(),
    links: links.optional(),
    withdrawn: z.boolean().optional(),
    altId: optionalText(200),
    controls: z.array(controlDocSchema).max(1000).optional(),
    extra: z.unknown().optional(),
  }),
);
const groupDocSchema: z.ZodType<GroupDocInput> = z.lazy(() =>
  z.strictObject({
    id: catalogItemIdSchema,
    class: optionalText(200),
    title,
    groups: z.array(groupDocSchema).max(1000).optional(),
    controls: z.array(controlDocSchema).max(5000).optional(),
    extra: z.unknown().optional(),
  }),
);
export const catalogDocumentSchema = z.strictObject({
  metadata: catalogMetadataSchema.default({}),
  groups: z.array(groupDocSchema).max(1000).default([]),
  controls: z.array(controlDocSchema).max(5000).default([]),
  extra: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Opaque catalog-level OSCAL fields (ADR-24), stored as oscalExtra'),
});

export const createCatalogRevisionSchema = z.strictObject({
  basedOn: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Must be the latest approved revision (the default)'),
  edits: catalogEditsSchema.optional(),
  document: catalogDocumentSchema.optional().describe('Full content instead of edits (import)'),
  note: z.string().trim().max(5000).optional().describe('Why this change is proposed'),
});

/** Anchor of a comment on a catalog revision: the catalog, a group or a control. */
export const catalogAnchorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('catalog'), key: z.string().max(100).optional() }),
  z.strictObject({ kind: z.literal('group'), key: catalogItemIdSchema }),
  z.strictObject({ kind: z.literal('control'), key: catalogItemIdSchema }),
]);

export const catalogCommentInputSchema = z.object({
  anchor: catalogAnchorSchema
    .optional()
    .describe('Required for a new thread; a reply inherits the anchor of its thread'),
  body: z.string().trim().min(1, 'Text is required').max(20000),
  parentId: z.uuid().nullable().optional(),
});

export const agentCatalogScopeSchema = z.strictObject({
  catalog: catalogKeySchema
    .nullable()
    .optional()
    .describe('Catalog key; null or absent = all catalogs of the workspace'),
  scope: agentScopeSchema,
});

/** Workspace-level chat decision of an agent: a catalog approval decided in chat (REQ-2.15). */
export const recordCatalogChatDecisionSchema = z
  .strictObject({
    humanUserId: z.uuid().optional().describe('User id of the compliance manager who decided'),
    humanEmail: z.email().max(320).optional().describe('E-mail of the human (instead of the id)'),
    action: z.literal('catalog.approve'),
    target: z.strictObject({ catalog: catalogKeySchema, revision: z.number().int().positive() }),
    payload: z
      .strictObject({
        overrideReason: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .optional()
          .describe('Solo mode: the reason of the human to override open comments'),
      })
      .optional(),
    quote: z
      .string()
      .trim()
      .min(1, 'The statement of the human is required')
      .max(4000)
      .describe('The words of the human from the conversation, verbatim'),
  })
  .refine((v) => (v.humanUserId === undefined) !== (v.humanEmail === undefined), {
    message: 'Give exactly one of humanUserId or humanEmail.',
    path: ['humanUserId'],
  });

/** Workspace-level mandate for catalog approvals (delegation, catalog solo mode only). */
export const grantCatalogMandateSchema = z
  .strictObject({
    agentId: z.uuid(),
    actions: z
      .array(z.literal('catalog.approve'))
      .min(1)
      .max(1)
      .optional()
      .describe('Default ["catalog.approve"]'),
    expiresInDays: z.number().int().min(1).max(MAX_MANDATE_DAYS).optional(),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((v) => (v.expiresInDays === undefined) !== (v.expiresAt === undefined), {
    message: 'Give exactly one of expiresInDays or expiresAt (an expiry is mandatory).',
    path: ['expiresInDays'],
  });

/** Source fields given with an import; missing ones come from the OSCAL metadata. */
export const catalogSourcePatchSchema = z.strictObject({
  publisher: z.string().trim().max(2000).optional(),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .nullable()
    .optional(),
  edition: z.string().trim().max(200).optional(),
  publishedAt: z.string().trim().max(40).nullable().optional(),
  licence: z.string().trim().max(500).optional(),
  attribution: z.string().trim().max(5000).optional(),
  textRestricted: z.boolean().optional(),
});

const oscalInput = z
  .unknown()
  .refine((v) => v !== undefined && v !== null, 'Required')
  .describe('OSCAL catalog document (JSON object, or JSON text)');

/** OSCAL catalog import (REQ-2.7): into an existing catalog (new draft) or a new catalog. */
export const importCatalogSchema = z.strictObject({
  catalog: catalogKeySchema
    .optional()
    .describe(
      'Catalog key: an existing catalog gets a new draft revision, otherwise the catalog is created with this key. Absent: a free key derived from the OSCAL title.',
    ),
  oscal: oscalInput,
  title: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe('Title of a new catalog; default: the OSCAL metadata title'),
  description: z.string().max(20000).optional(),
  source: catalogSourcePatchSchema
    .optional()
    .describe(
      'Source and licence of a new catalog (edition and publishedAt default to the OSCAL metadata)',
    ),
  note: z.string().trim().max(5000).optional().describe('Note on the created draft revision'),
});

/** Preview of an import (counts, suggested key) without writing anything. */
export const previewCatalogImportSchema = z.strictObject({
  catalog: catalogKeySchema.optional(),
  oscal: oscalInput,
});

export const installCatalogTemplateSchema = z.strictObject({
  catalog: catalogKeySchema
    .optional()
    .describe('Key of the new catalog; default: the template key'),
});

/** Update source of a catalog (REQ-2.8). */
export const catalogUpdateSourceSchema = z.strictObject({
  kind: z.literal('url').default('url'),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .describe('OSCAL catalog JSON; https (http only where private targets are allowed)'),
  format: z.literal('oscal-json').default('oscal-json'),
  interval: z.enum(['daily', 'weekly']).default('weekly'),
});
