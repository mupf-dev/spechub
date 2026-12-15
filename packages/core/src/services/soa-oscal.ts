import { projectFor, type ServiceContext } from '../context.ts';
import { DomainError } from '../errors.ts';
import { renderOscalComponentDefinition, type StatementOfApplicability } from '../oscal/soa.ts';

/**
 * Statement of applicability as an OSCAL component definition (REQ-2.17, ADR-24): one
 * component per project, one control implementation per subscribed catalog revision, one
 * implemented requirement per subscribed control with status, scope, requirements,
 * justification, decision and deviation owner/deadline as `urn:spechub:oscal` props.
 *
 * The SoA data (subscriptions, applicability, deviations) arrives with phase 7 milestone 2
 * (migration 0012, `services/compliance.ts`).
 * TODO(M2): replace `soaNotAvailable` by the milestone-2 loader of the project's SoA
 * (subscribed controls incl. unmapped ones, applicability rows, deviation owner display
 * names) and let `exportStatementOfApplicability(ctx, key, 'oscal')` call
 * `exportSoaOscal`.
 */
export type SoaLoader = (
  ctx: ServiceContext,
  projectKey: string,
) => Promise<StatementOfApplicability>;

export type SoaOscalExport = {
  project: string;
  contentType: string;
  filename: string;
  body: string;
};

/** Default loader until milestone 2 is merged: the project has no SoA data yet. */
export const soaNotAvailable: SoaLoader = (_ctx, projectKey) =>
  Promise.reject(
    new DomainError(
      'NOT_CONFIGURED',
      `The statement of applicability of ${projectKey} is not available on this server yet.`,
      {
        hint: 'SoA export needs catalog subscriptions and applicability (phase 7 milestone 2).',
      },
    ),
  );

/** OSCAL component definition of a project's SoA (readers of the project and up). */
export async function exportSoaOscal(
  ctx: ServiceContext,
  projectKey: string,
  opts: { load?: SoaLoader; now?: Date } = {},
): Promise<SoaOscalExport> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const soa = await (opts.load ?? soaNotAvailable)(ctx, project.key);
  const doc = renderOscalComponentDefinition({
    ...soa,
    generatedAt: soa.generatedAt || (opts.now ?? new Date()).toISOString(),
  });
  const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
  return {
    project: project.key,
    contentType: 'application/json; charset=utf-8',
    filename: `${project.key}-soa-${day}.oscal.json`,
    body: `${JSON.stringify(doc, null, 2)}\n`,
  };
}
