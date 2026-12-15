import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type {
  CoverageView,
  DecisionSummary,
  RequirementTraceTask,
  RevisionStatus,
} from '../api/types';
import { t } from '../i18n';
import {
  decisionGroups,
  flattenEvidence,
  impactSummary,
  sortPanelTasks,
  traceEvidenceCount,
  type DecisionGroups,
} from '../lib/links';
import { firstLine } from '../lib/refs';
import { compliancePath } from '../lib/compliance';
import type { ControlTrace } from '../api/compliance-types';
import { coverageLabel, ErrorBox, Markdown, priorityLabel, statusLabel } from './common';
import { RefChip, ReqChip } from './refs';
import { EvidenceTypeTag } from './tasks';

/** Accepted project-wide decisions (shared cache for spec page, panel and task page). */
export const projectWideQuery = (project: string) => ({
  queryKey: ['decisions', project, { scope: 'project', status: 'accepted' }],
  queryFn: () => api.decisions(project, { scope: 'project', status: 'accepted' }),
  staleTime: 30_000,
});

/** Link to the decisions tab with the propose form prefilled with spec (and requirement). */
export function proposePath(project: string, spec: string, req?: string): string {
  const q = new URLSearchParams({ tab: 'decisions', propose: '1', spec });
  if (req) q.set('req', req);
  return `/projects/${encodeURIComponent(project)}?${q.toString()}`;
}

function Skeleton() {
  return (
    <div className="skeleton" role="status" aria-label={t('common.loading')}>
      <span />
      <span />
      <span />
    </div>
  );
}

function PanelSection({
  title,
  children,
  id,
}: {
  title: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="lp-section" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

/** Collapsible group with a count in the summary („Gilt projektweit (14)“). */
function Group({ label, children, open }: { label: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="lp-group" open={open}>
      <summary>{label}</summary>
      {children}
    </details>
  );
}

function DecisionRow({ project, d }: { project: string; d: DecisionSummary }) {
  return (
    <li className="lp-decision">
      <RefChip
        project={project}
        refKey={d.key}
        kind="adr"
        title={d.title}
        status={d.status}
        excerpt={d.excerpt}
      />
      {d.excerpt && <p className="lp-excerpt clamp2">{d.excerpt}</p>}
    </li>
  );
}

/**
 * Decision section of the panel (P1.2 §4): linked accepted with excerpt, proposed („nicht
 * verbindlich“), „Gilt projektweit (n)“ collapsed, „Abgelöst / abgelehnt (n)“ collapsed.
 */
export function DecisionGroupsView({
  project,
  groups,
  subject,
  actions,
}: {
  project: string;
  groups: DecisionGroups;
  /** Key of the requirement, for the successor hint. */
  subject?: string;
  actions?: ReactNode;
}) {
  const linkedKeys = new Set([...groups.linked, ...groups.proposed].map((d) => d.key));
  return (
    <div className="lp-decisions">
      <h4 className="lp-sub">{t('links.group.linked')}</h4>
      {groups.linked.length === 0 ? (
        <p className="muted small">{t('links.noDecisions')}</p>
      ) : (
        <ul className="plain">
          {groups.linked.map((d) => (
            <DecisionRow key={d.key} project={project} d={d} />
          ))}
        </ul>
      )}
      {groups.proposed.length > 0 && (
        <>
          <h4 className="lp-sub">
            {t('links.group.proposed')}{' '}
            <span className="badge not-binding">{t('links.notBinding')}</span>
          </h4>
          <ul className="plain">
            {groups.proposed.map((d) => (
              <DecisionRow key={d.key} project={project} d={d} />
            ))}
          </ul>
        </>
      )}
      <Group label={t('links.group.project', { n: groups.project.length })}>
        {groups.project.length === 0 ? (
          <p className="muted small">{t('trace.none')}</p>
        ) : (
          <ul className="plain lp-compact">
            {groups.project.map((d) => (
              <li key={d.key}>
                <RefChip
                  project={project}
                  refKey={d.key}
                  kind="adr"
                  title={d.title}
                  status={d.status}
                  excerpt={d.excerpt}
                />
              </li>
            ))}
          </ul>
        )}
      </Group>
      <Group label={t('links.group.inactive', { n: groups.inactive.length })}>
        {groups.inactive.length === 0 ? (
          <p className="muted small">{t('trace.none')}</p>
        ) : (
          <ul className="plain lp-compact">
            {groups.inactive.map((d) => (
              <li key={d.key}>
                <InactiveRow project={project} d={d} subject={subject} linked={linkedKeys} />
              </li>
            ))}
          </ul>
        )}
      </Group>
      {actions}
    </div>
  );
}

/** Superseded/rejected decision; superseded ones show the successor and whether it is linked. */
function InactiveRow({
  project,
  d,
  subject,
  linked,
}: {
  project: string;
  d: DecisionSummary;
  subject?: string;
  linked: Set<string>;
}) {
  const view = useQuery({
    queryKey: ['decision', project, d.key],
    queryFn: () => api.decision(project, d.key),
    enabled: d.status === 'superseded',
    staleTime: 30_000,
  });
  const succ = view.data?.supersededBy ?? null;
  return (
    <>
      <RefChip
        project={project}
        refKey={d.key}
        kind="adr"
        title={d.title}
        status={d.status}
        supersededBy={succ}
      />
      {succ && subject && !linked.has(succ) && (
        <p className="muted small">{t('links.successorUnlinked', { adr: succ, req: subject })}</p>
      )}
    </>
  );
}

/** Task list of the panel: chip with status/stale, plan, evidence count. */
export function PanelTasks({ project, tasks }: { project: string; tasks: RequirementTraceTask[] }) {
  if (!tasks.length) return <p className="muted small">{t('links.noTasks')}</p>;
  return (
    <ul className="plain lp-compact">
      {sortPanelTasks(tasks).map((x) => {
        const n = traceEvidenceCount(x);
        return (
          <li key={x.key}>
            <RefChip
              project={project}
              refKey={x.key}
              kind="task"
              title={x.title}
              status={x.status}
              state={x.stale ? 'stale' : null}
            />
            {x.plan && <RefChip project={project} refKey={x.plan} kind="plan" peek={false} />}
            {n > 0 && (
              <span className="badge ev-count" title={t('task.evidenceCount', { n })}>
                ✓ {n}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Evidence of the tasks: type, label/URL (external link), task chip. */
export function PanelEvidence({
  project,
  tasks,
}: {
  project: string;
  tasks: RequirementTraceTask[];
}) {
  const rows = flattenEvidence(tasks);
  if (!rows.length) return <p className="muted small">{t('links.noEvidence')}</p>;
  return (
    <ul className="plain lp-evidence">
      {rows.map((e, i) => (
        <li key={`${e.task}-${i}`}>
          <EvidenceTypeTag type={e.type} />{' '}
          {/^https?:\/\//i.test(e.url) ? (
            <a href={e.url} target="_blank" rel="noopener noreferrer nofollow">
              {e.label || hostOf(e.url)}
            </a>
          ) : (
            <span>{e.label || e.url}</span>
          )}{' '}
          <RefChip project={project} refKey={e.task} kind="task" />
        </li>
      ))}
    </ul>
  );
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.length > 1 ? u.pathname : ''}`;
  } catch {
    return url;
  }
}

/** Requirement text collapsed to four lines with „mehr“/„weniger“. */
function Collapsible({ source }: { source: string }) {
  const [open, setOpen] = useState(false);
  const long = source.split('\n').length > 4 || source.length > 320;
  return (
    <div className={`lp-text${open || !long ? '' : ' clamp4'}`}>
      <Markdown source={source} className="small" />
      {long && (
        <button
          type="button"
          className="ghost small"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? t('links.less') : t('links.more')}
        </button>
      )}
    </div>
  );
}

type Shell = {
  title: string;
  /** Key of the subject (REQ/ADR/TASK): shown large under the eyebrow „Verknüpfungen“. */
  subject?: string;
  onClose?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** Drawer mode (≤ 1100 px on the spec page): dialog semantics, non-modal. */
  drawer?: boolean;
};

function PanelShell({ title, subject, onClose, children, footer, className, drawer }: Shell) {
  return (
    <section
      className={`links-panel card${className ? ` ${className}` : ''}`}
      aria-labelledby="links-title"
      role={drawer ? 'dialog' : undefined}
      aria-modal={drawer ? false : undefined}
    >
      <div className="lp-top">
        {subject ? (
          <h2 id="links-title" tabIndex={-1} className="lp-title">
            <span className="sr-only">{title}</span>
            <span className="lp-eyebrow" aria-hidden="true">
              {t('links.eyebrow')}
            </span>
            <span className="lp-subject" aria-hidden="true">
              {subject}
            </span>
          </h2>
        ) : (
          <h2 id="links-title" tabIndex={-1}>
            {title}
          </h2>
        )}
        <span className="spacer" />
        {onClose && (
          <button
            type="button"
            className="ghost icon icon-btn"
            aria-label={t('common.close')}
            title={`${t('common.close')} (Esc)`}
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      <div className="lp-body">{children}</div>
      {footer && <div className="lp-foot">{footer}</div>}
    </section>
  );
}

/**
 * Verknüpfungen of a requirement (P1.2): header with revision line, requirement text,
 * criteria with coverage, decisions grouped, tasks, evidence.
 */
export function RequirementLinksPanel({
  project,
  req,
  shownRevision,
  shownStatus,
  coverage,
  canPropose,
  onClose,
  drawer,
}: {
  project: string;
  req: string;
  /** Revision shown on the page (for the mismatch line). */
  shownRevision?: number;
  shownStatus?: RevisionStatus;
  coverage?: CoverageView;
  canPropose: boolean;
  onClose: () => void;
  drawer?: boolean;
}) {
  const trace = useQuery({
    queryKey: ['reqTrace', project, req],
    queryFn: () => api.requirementTrace(project, req),
  });
  const projectWide = useQuery(projectWideQuery(project));
  const d = trace.data;
  const covRow = coverage?.requirements.find((r) => r.key === req);
  const latest = d?.latestApprovedRevision ?? null;
  const groups = d ? decisionGroups(d.decisions, projectWide.data?.items ?? []) : null;
  return (
    <PanelShell
      title={t('links.panelTitle', { key: req })}
      subject={req}
      onClose={onClose}
      drawer={drawer}
      footer={
        <span className="lp-hint">
          <kbd>j</kbd> / <kbd>J</kbd> {t('links.hintNext')} · <kbd>Esc</kbd> {t('common.close')}
        </span>
      }
    >
      {trace.isPending && <Skeleton />}
      <ErrorBox error={trace.error} onRetry={() => void trace.refetch()} />
      {d && groups && (
        <>
          <div className="lp-head">
            {d.state !== 'current' && (
              <RefChip
                project={project}
                refKey={d.key}
                kind="req"
                noLink
                peek={false}
                state={d.state}
                revision={d.state === 'draft_only' ? d.revision : latest}
              />
            )}
            <span className={`badge prio prio-${d.priority}`}>{priorityLabel(d.priority)}</span>
            {covRow && <CoverageDot status={covRow.status} pill />}
            {d.state === 'current' && (
              <span className="lp-rev">{t('links.revisionNote', { n: d.revision })}</span>
            )}
          </div>
          {d.state === 'removed' && latest !== null && (
            <p className="alert warn small" role="note">
              {t('links.removedReq', { key: d.key, n: latest, m: d.revision })}
            </p>
          )}
          {d.state === 'draft_only' && (
            <p className="alert warn small" role="note">
              {t('links.draftOnlyReq', { key: d.key, n: d.revision })}
            </p>
          )}
          {d.state === 'current' &&
            shownRevision !== undefined &&
            shownRevision !== d.revision &&
            shownStatus && (
              <p className="muted small lp-mismatch">
                {t('links.revisionMismatch', {
                  shown: shownRevision,
                  status: statusLabel(shownStatus),
                  n: d.revision,
                })}
              </p>
            )}
          <PanelSection title={t('links.section.requirement')}>
            <Collapsible source={d.text} />
          </PanelSection>
          <PanelSection title={t('links.section.criteria')}>
            {d.criteria.length === 0 ? (
              <p className="muted small">{t('trace.none')}</p>
            ) : (
              <ul className="plain lp-compact">
                {d.criteria.map((c) => {
                  const cov = covRow?.criteria.find((x) => x.key === c.key);
                  return (
                    <li key={c.key}>
                      <RefChip project={project} refKey={c.key} kind="ac" title={c.text} />
                      {cov && <CoverageDot status={cov.status} />}
                      {cov &&
                        cov.tasks.map((k) => (
                          <RefChip key={k} project={project} refKey={k} kind="task" />
                        ))}
                    </li>
                  );
                })}
              </ul>
            )}
          </PanelSection>
          <PanelSection title={t('links.section.decisions')}>
            <DecisionGroupsView
              project={project}
              groups={groups}
              subject={d.key}
              actions={
                canPropose && (
                  <Link className="small" to={proposePath(project, d.spec, d.key)}>
                    + {t('spec.proposeDecision')}
                  </Link>
                )
              }
            />
          </PanelSection>
          {d.controls && d.controls.length > 0 && (
            <PanelSection title={t('links.section.controls')}>
              <PanelControls project={project} controls={d.controls} />
            </PanelSection>
          )}
          <PanelSection title={t('links.section.tasks')}>
            <PanelTasks project={project} tasks={d.tasks ?? []} />
          </PanelSection>
          <PanelSection title={t('links.section.evidence')}>
            <PanelEvidence project={project} tasks={d.tasks ?? []} />
          </PanelSection>
        </>
      )}
    </PanelShell>
  );
}

/** Controls mapped to the requirement (AC-2.4.2); each opens its decision in the compliance tab. */
export function PanelControls({
  project,
  controls,
}: {
  project: string;
  controls: ControlTrace[];
}) {
  return (
    <ul className="plain lp-compact lp-controls">
      {controls.map((c) => (
        <li key={`${c.catalog}/${c.id}`}>
          <Link className="control-ref" to={compliancePath(project, c)}>
            <code>
              {c.catalog} {c.label ?? c.id}
            </code>{' '}
            <span className="control-ref-title">{c.title}</span>
          </Link>{' '}
          <span className="muted small">r{c.revision}</span>
          {c.status === 'deviation' && c.deviationState ? (
            <span className={`badge devstate devstate-${c.deviationState}`}>
              {t('compliance.status.deviation')}:{' '}
              {t(`compliance.devState.${c.deviationState}` as const)}
            </span>
          ) : (
            c.scope === 'project' && (
              <span className="badge scope-project">{t('compliance.scope.project')}</span>
            )
          )}
          {c.stale && <span className="badge stale">{t('compliance.stale')}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Verknüpfungen of a decision (P1.4 aside): affected requirements with state, impact
 * summary with tasks, evidence.
 */
export function DecisionLinksPanel({
  project,
  adr,
  onClose,
}: {
  project: string;
  adr: string;
  onClose?: () => void;
}) {
  const trace = useQuery({
    queryKey: ['decisionTrace', project, adr],
    queryFn: () => api.decisionTrace(project, adr),
  });
  const d = trace.data;
  const impact = d ? impactSummary(d.tasks) : null;
  return (
    <PanelShell title={t('links.panelTitle', { key: adr })} subject={adr} onClose={onClose}>
      {trace.isPending && <Skeleton />}
      <ErrorBox error={trace.error} onRetry={() => void trace.refetch()} />
      {d && impact && (
        <>
          <PanelSection title={t('links.section.affected')}>
            {d.requirements.length === 0 ? (
              <p className="muted small">{t('decision.noLinks')}</p>
            ) : (
              <ul className="plain lp-reqs">
                {d.requirements.map((r) => (
                  <li key={r.key}>
                    <ReqChip
                      project={project}
                      refKey={r.key}
                      spec={r.spec}
                      state={r.state}
                      revision={
                        r.state === 'removed'
                          ? (d.specs.find((s) => s.key === r.spec)?.latestApprovedRevision ?? null)
                          : r.revision
                      }
                    />
                    <span className="lp-line muted small">{firstLine(r.text)}</span>
                  </li>
                ))}
              </ul>
            )}
          </PanelSection>
          <PanelSection title={t('decision.impact')}>
            <p className="small">
              {t('decision.impactSummary', { t: impact.total, d: impact.done, s: impact.stale })}
            </p>
            <PanelTasks project={project} tasks={d.tasks} />
          </PanelSection>
          <PanelSection title={t('links.section.evidence')}>
            <PanelEvidence project={project} tasks={d.tasks} />
          </PanelSection>
        </>
      )}
    </PanelShell>
  );
}

/**
 * Coverage status as mark (+ label): the mark differs in shape per status (dashed ring, half,
 * full, ringed dot), never colour only; the label is the accessible text. `pill` puts it on
 * a tinted background (requirement head).
 */
export function CoverageDot({
  status,
  withLabel,
  pill,
}: {
  status: CoverageView['requirements'][number]['status'];
  withLabel?: boolean;
  pill?: boolean;
}) {
  const label = coverageLabel(status);
  return (
    <span
      className={`cov cov-inline cov-${status}${pill ? ' cov-pill' : ''}`}
      title={t('spec.strip.coverage', { status: label })}
    >
      <span className="cov-mark" aria-hidden="true" />
      {withLabel || pill ? (
        <span className="cov-label">{label}</span>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
