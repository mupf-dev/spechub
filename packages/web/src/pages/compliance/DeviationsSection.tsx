import { useMutation } from '@tanstack/react-query';
import { complianceApi } from '../../api/compliance';
import type { ApplicabilityView, ProjectControlSummary } from '../../api/compliance-types';
import { ErrorBox } from '../../components/common';
import { RefChip } from '../../components/refs';
import { useToast } from '../../components/toast';
import { t } from '../../i18n';
import {
  deadlineBadge,
  deviationApproveBlock,
  deviationRows,
  missingApprovals,
} from '../../lib/compliance';
import type { ComplianceCtx } from './context';
import { DeadlineBadge, DeviationStateBadge, missingApprovalText } from './parts';

/**
 * Deviations sorted by deadline, overdue first and highlighted (ADR-23); approve per project
 * setting `deviationApproval` (solo: the owner too).
 */
export function DeviationsSection({
  ctx,
  controls,
  onOpen,
}: {
  ctx: ComplianceCtx;
  controls: ProjectControlSummary[];
  onOpen: (catalog: string, id: string) => void;
}) {
  const toast = useToast();
  const rows = deviationRows(controls);
  const approve = useMutation({
    mutationFn: (a: ApplicabilityView) => complianceApi.approveDeviation(ctx.key, a),
    onSuccess: async (r) => {
      toast(
        r.deviation?.state === 'approved'
          ? t('compliance.dev.approved')
          : t('compliance.dev.approvalAdded'),
      );
      await ctx.refresh();
    },
  });
  if (rows.length === 0) return null;
  const overdue = rows.filter(
    (r) => deadlineBadge(r.deviation, ctx.today, ctx.reminderDays).tone === 'overdue',
  ).length;
  return (
    <section className="compliance-deviations" aria-labelledby="cdev-title">
      <div className="section-head">
        <h2 id="cdev-title">{t('compliance.dev.listTitle', { n: rows.length })}</h2>
        {overdue > 0 && (
          <span className="badge deadline deadline-overdue">
            {t('compliance.dev.overdueCount', { n: overdue })}
          </span>
        )}
      </div>
      <p className="muted small">
        {t(`compliance.dev.approvalNote.${ctx.approver.setting}` as const)}
        {ctx.approver.solo && ` ${t('compliance.dev.soloNote')}`}
      </p>
      <table className="table deviation-table">
        <thead>
          <tr>
            <th>{t('compliance.controls.control')}</th>
            <th>{t('compliance.field.deadline')}</th>
            <th>{t('compliance.dev.state')}</th>
            <th>{t('compliance.field.owner')}</th>
            <th>{t('compliance.dev.approvals')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ control: c, applicability: a, deviation: d }) => {
            const tone = deadlineBadge(d, ctx.today, ctx.reminderDays).tone;
            const block = deviationApproveBlock(d, ctx.approver);
            const missing = missingApprovals(d, ctx.approver.setting, ctx.approver.solo);
            return (
              <tr key={`${c.catalog}/${c.id}`} className={`dev-row dev-${tone}`}>
                <td>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => onOpen(c.catalog, c.id)}
                  >
                    <code>
                      {c.catalog} {c.label ?? c.id}
                    </code>{' '}
                    {c.title}
                  </button>
                  {d.followUpTask && (
                    <RefChip project={ctx.key} refKey={d.followUpTask} kind="task" />
                  )}
                </td>
                <td>
                  <DeadlineBadge deviation={d} today={ctx.today} reminderDays={ctx.reminderDays} />
                </td>
                <td>
                  <DeviationStateBadge state={d.state} />
                </td>
                <td>{d.owner.label}</td>
                <td>
                  {d.approvals.length > 0 && (
                    <span className="small">{d.approvals.map((x) => x.label).join(', ')}</span>
                  )}
                  {missing.length > 0 && (
                    <span className="muted small">
                      {' '}
                      {t('compliance.dev.missing', { who: missingApprovalText(missing) })}
                    </span>
                  )}
                  {d.state === 'proposed' && block === null && (
                    <button
                      type="button"
                      className="small primary"
                      disabled={approve.isPending}
                      onClick={() => approve.mutate(a)}
                    >
                      {t('compliance.dev.approve')}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <ErrorBox error={approve.error} />
    </section>
  );
}
