import {
  getProjectWorkingAgreement,
  getWorkspaceWorkingAgreement,
  listWorkingAgreementVersions,
  saveWorkingAgreement,
  workingAgreementInputSchema,
  type ServiceContext,
  type WorkingAgreementVersionView,
  type WorkingAgreementView,
} from '@spechub/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { pageOf } from './responses.ts';
import { ifMatch } from './routes.ts';

/**
 * Working agreement per project and workspace default (REQ-1.32): read by every member and
 * agent, saved as a new version by project maintainers+ (project) or workspace admins
 * (default). ETag = version of the edited record (0 = never saved).
 */
const o = z.looseObject;
const ts = z.string().describe('ISO 8601 timestamp');

export const workingAgreementView = o({
  project: z.string().nullable().describe('Project key; null for the workspace default'),
  source: z
    .enum(['project', 'workspace', 'none'])
    .describe('Where the effective text comes from: own project text, workspace default, none'),
  text: z.string().describe('Effective Markdown text'),
  effectiveVersion: z.number().int().describe('Version of the effective text; 0 = none'),
  updatedAt: ts.nullable(),
  updatedBy: z.string().nullable(),
  note: z.string(),
  version: z.number().int().describe('Version of this record (ETag); 0 = never saved'),
  ownText: z.string().describe('The record’s own text; empty when the project uses the default'),
  canEdit: z.boolean(),
});

export const workingAgreementVersionView = o({
  version: z.number().int(),
  text: z.string(),
  note: z.string(),
  author: z.string(),
  authorKind: z.enum(['human', 'system']),
  createdAt: ts,
});

type Same<S extends z.ZodType, T> = [z.output<S>] extends [T]
  ? [T] extends [z.output<S>]
    ? true
    : 'schema claims fields the type lacks'
  : 'schema misses fields of the type';
const checks: true[] = [
  true as Same<typeof workingAgreementView, WorkingAgreementView>,
  true as Same<typeof workingAgreementVersionView, WorkingAgreementVersionView>,
];
void checks;

const keyParams = z.object({ key: z.string().min(1).max(64) });
const ifMatchHeader = z.looseObject({
  'if-match': z
    .string()
    .optional()
    .describe('"<version>" from the ETag of the last read ("0" for the first save)'),
});
const page = <T>(items: T[]) => ({ items, nextCursor: null });
const etag = (reply: FastifyReply, version: number) => reply.header('ETag', `"${version}"`);
const bodyLimit = 256 * 1024;

export function registerWorkingAgreementRoutes(
  app: FastifyInstance,
  ctx: (req: FastifyRequest) => ServiceContext,
): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const P = '/api/v1/projects/:key/working-agreement';
  const W = '/api/v1/workspace/working-agreement';

  r.get(
    P,
    {
      schema: {
        tags: ['projects'],
        summary:
          'Working agreement of the project (its own, else the workspace default; ETag = version of the project record)',
        params: keyParams,
        response: { 200: workingAgreementView },
      },
    },
    async (req, reply) => {
      const a = await getProjectWorkingAgreement(ctx(req), req.params.key);
      etag(reply, a.version);
      return a;
    },
  );
  r.put(
    P,
    {
      bodyLimit,
      schema: {
        tags: ['projects'],
        summary:
          'Save a new version of the project working agreement (maintainer+, humans only; If-Match). Empty text = use the workspace default again.',
        params: keyParams,
        headers: ifMatchHeader,
        body: workingAgreementInputSchema,
        response: { 200: workingAgreementView },
      },
    },
    async (req, reply) => {
      const a = await saveWorkingAgreement(ctx(req), req.params.key, req.body, ifMatch(req));
      etag(reply, a.version);
      return a;
    },
  );
  r.get(
    `${P}/history`,
    {
      schema: {
        tags: ['projects'],
        summary: 'Versions of the project’s own working agreement, newest first',
        params: keyParams,
        response: { 200: pageOf(workingAgreementVersionView) },
      },
    },
    async (req) => page(await listWorkingAgreementVersions(ctx(req), req.params.key)),
  );

  r.get(
    W,
    {
      schema: {
        tags: ['workspace'],
        summary: 'Default working agreement of the workspace (ETag = version)',
        response: { 200: workingAgreementView },
      },
    },
    async (req, reply) => {
      const a = await getWorkspaceWorkingAgreement(ctx(req));
      etag(reply, a.version);
      return a;
    },
  );
  r.put(
    W,
    {
      bodyLimit,
      schema: {
        tags: ['workspace'],
        summary: 'Save a new version of the default working agreement (workspace admin; If-Match)',
        headers: ifMatchHeader,
        body: workingAgreementInputSchema,
        response: { 200: workingAgreementView },
      },
    },
    async (req, reply) => {
      const a = await saveWorkingAgreement(ctx(req), null, req.body, ifMatch(req));
      etag(reply, a.version);
      return a;
    },
  );
  r.get(
    `${W}/history`,
    {
      schema: {
        tags: ['workspace'],
        summary: 'Versions of the default working agreement, newest first',
        response: { 200: pageOf(workingAgreementVersionView) },
      },
    },
    async (req) => page(await listWorkingAgreementVersions(ctx(req), null)),
  );
}
