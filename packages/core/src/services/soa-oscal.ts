import { projectFor, type ServiceContext } from '../context.ts';
import { renderOscalComponentDefinition, type StatementOfApplicability } from '../oscal/soa.ts';
import { getStatementOfApplicability } from './compliance.ts';

/**
 * Statement of applicability as an OSCAL component definition (REQ-2.17, ADR-24): one
 * component per project, one control implementation per subscribed catalog revision, one
 * implemented requirement per subscribed control with status, scope, requirements,
 * justification, decision and deviation owner/deadline as `urn:spechub:oscal` props.
 *
 * The SoA data (subscriptions, applicability, deviations) comes from
 * `getStatementOfApplicability` (`services/compliance.ts`, milestone 2); tests may inject a
 * loader. `exportStatementOfApplicability(ctx, key, 'oscal')` returns this export's body.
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

/** The project's SoA from the database (milestone 2). */
export const loadStatementOfApplicability: SoaLoader = (ctx, projectKey) =>
  getStatementOfApplicability(ctx, projectKey);

/** OSCAL component definition of a project's SoA (readers of the project and up). */
export async function exportSoaOscal(
  ctx: ServiceContext,
  projectKey: string,
  opts: { load?: SoaLoader; now?: Date } = {},
): Promise<SoaOscalExport> {
  const project = await projectFor(ctx, projectKey, 'project.read');
  const soa = await (opts.load ?? loadStatementOfApplicability)(ctx, project.key);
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
