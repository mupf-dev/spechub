import type { ApplicabilityProposalView } from '../../api/compliance-types';
import { t } from '../../i18n';
import { ProposalItem } from './ApplicabilityDialog';
import type { ComplianceCtx } from './context';

/** Inbox of open mapping proposals (agents' `propose_mapping`, contributors); AC-2.16.2. */
export function ProposalsSection({
  ctx,
  proposals,
  onOpen,
}: {
  ctx: ComplianceCtx;
  proposals: ApplicabilityProposalView[];
  onOpen: (catalog: string, id: string) => void;
}) {
  return (
    <section className="compliance-proposals" aria-labelledby="cprop-title">
      <div className="section-head">
        <h2 id="cprop-title">{t('compliance.prop.title', { n: proposals.length })}</h2>
      </div>
      <p className="muted small">{t('compliance.prop.help')}</p>
      <ul className="plain proposal-inbox">
        {proposals.map((p) => (
          <ProposalItem
            key={p.id}
            ctx={ctx}
            p={p}
            head={
              <button
                type="button"
                className="link-button"
                onClick={() => onOpen(p.catalog, p.control)}
              >
                <code>
                  {p.catalog} {p.control}
                </code>
              </button>
            }
          />
        ))}
      </ul>
    </section>
  );
}
