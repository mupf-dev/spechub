import { Link } from 'react-router';
import type {
  ApplicabilityInput,
  ApplicabilityStatus,
  ControlCoverageStatus,
  DeviationState,
  DeviationView,
} from '../../api/compliance-types';
import { t } from '../../i18n';
import {
  compliancePath,
  coverageClass,
  deadlineBadge,
  type FieldError,
  type MissingApproval,
} from '../../lib/compliance';

/** Small building blocks of the compliance tab (badges, control links, field errors). */

export const coverageStatusLabel = (s: ControlCoverageStatus) => t(`compliance.cov.${s}` as const);
export const applicabilityLabel = (s: ApplicabilityStatus) => t(`compliance.status.${s}` as const);
export const deviationStateLabel = (s: DeviationState) => t(`compliance.devState.${s}` as const);

/** Coverage pill: shape + colour + text. */
export function CoverageBadge({ status }: { status: ControlCoverageStatus }) {
  return (
    <span className={`badge ccov ${coverageClass(status)}`}>
      <span className="cov-dot" aria-hidden="true" />
      {coverageStatusLabel(status)}
    </span>
  );
}

export function StaleMark() {
  return (
    <span className="badge stale" title={t('compliance.staleHint')}>
      {t('compliance.stale')}
    </span>
  );
}

export function DeviationStateBadge({ state }: { state: DeviationState }) {
  return <span className={`badge devstate devstate-${state}`}>{deviationStateLabel(state)}</span>;
}

/** Deadline with remaining days: due (reminder window), overdue, ok. */
export function DeadlineBadge({
  deviation,
  today,
  reminderDays,
}: {
  deviation: Pick<DeviationView, 'deadline' | 'state'>;
  today: string;
  reminderDays: number;
}) {
  const b = deadlineBadge(deviation, today, reminderDays);
  const text =
    b.tone === 'closed'
      ? t('compliance.deadline.closed', { date: deviation.deadline })
      : b.tone === 'overdue'
        ? b.days < 0
          ? t('compliance.deadline.overdueDays', { date: deviation.deadline, n: -b.days })
          : t('compliance.deadline.overdue', { date: deviation.deadline })
        : b.days === 0
          ? t('compliance.deadline.today', { date: deviation.deadline })
          : t('compliance.deadline.inDays', { date: deviation.deadline, n: b.days });
  return <span className={`badge deadline deadline-${b.tone}`}>{text}</span>;
}

export function missingApprovalText(m: MissingApproval[]): string {
  return m.map((x) => t(`compliance.missing.${x}` as const)).join(t('compliance.missing.and'));
}

/** Link to a control in the compliance tab (opens its decision dialog). */
export function ControlLink({
  project,
  catalog,
  id,
  label,
  title,
}: {
  project: string;
  catalog: string;
  id: string;
  label?: string | null;
  title?: string;
}) {
  return (
    <Link className="control-ref" to={compliancePath(project, { catalog, id })}>
      <code>
        {catalog} {label || id}
      </code>
      {title ? <span className="control-ref-title"> {title}</span> : null}
    </Link>
  );
}

export function fieldErrorText(e: FieldError | undefined): string | null {
  if (!e) return null;
  if ('server' in e) return e.server;
  return t(`compliance.error.${e.code}` as const);
}

/** Error text under a field (`id` for `aria-describedby`). */
export function FieldErrorLine({ id, error }: { id: string; error: FieldError | undefined }) {
  const text = fieldErrorText(error);
  if (!text) return null;
  return (
    <span className="field-error" id={id} role="alert">
      {text}
    </span>
  );
}

/** One-line summary of a decision or proposal: status, scope, requirements, deviation. */
export function ApplicabilitySummary({
  input,
  ownerLabel,
}: {
  input: ApplicabilityInput;
  ownerLabel?: string;
}) {
  const parts: string[] = [applicabilityLabel(input.status)];
  if (input.status !== 'not_applicable' && input.scope === 'project')
    parts.push(t('compliance.scope.project'));
  if (input.requirements?.length) parts.push(input.requirements.join(', '));
  if (input.decision) parts.push(input.decision);
  if (input.status === 'deviation' && input.deviation)
    parts.push(
      t('compliance.deviationShort', {
        owner: ownerLabel ?? input.deviation.owner,
        date: input.deviation.deadline,
      }),
    );
  return <span className="appl-summary">{parts.join(' · ')}</span>;
}
