import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import type { CatalogAnchor, CatalogRevisionView } from '../../api/catalog-types';
import { ChatBadge } from '../../components/chat';
import { ConflictOrError } from '../../components/common';
import { formatDate, t } from '../../i18n';
import { commentDomId, threadDomId } from '../../lib/anchors';
import {
  approveHint,
  canApproveCatalog,
  catalogAnchorDomId,
  catalogGateReasons,
  catalogOverrideAllowed,
} from '../../lib/catalogs';
import { focusFirst, OverrideDialog } from '../spec/ReviewPanel';
import { catalogAnchorLabel } from './CatalogComments';

/**
 * Approval of a catalog revision (REQ-2.2, REQ-2.14): approvals x/y, approve button for
 * compliance managers, open comments from `APPROVAL_BLOCKED` with jump links, solo override
 * with reason, approvals recorded in a chat (REQ-2.15).
 */
export function CatalogReviewPanel({
  rev,
  meId,
  cm,
  onApproved,
  onReload,
  onReveal,
}: {
  rev: CatalogRevisionView;
  meId: string | undefined;
  cm: boolean;
  onApproved: (v: CatalogRevisionView) => Promise<void>;
  onReload: () => void;
  /** Opens the control of an anchor in the tree (its threads render with the detail). */
  onReveal?: (anchor: CatalogAnchor) => void;
}) {
  const [overriding, setOverriding] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const approve = useMutation({
    mutationFn: (reason?: string) =>
      api.approveCatalogRevision(rev.catalog, rev.number, rev.version, reason),
    onSuccess: async (v) => {
      setOverriding(false);
      await onApproved(v);
    },
  });
  if (rev.status === 'draft') return null;
  // The revision carries the effective workspace settings (solo: one approval).
  const mode = rev.approvalMode;
  const solo = mode === 'solo';
  const required = rev.requiredApprovals;
  const gate = catalogGateReasons(approve.error);
  const overridable = solo && catalogOverrideAllowed(approve.error, mode);
  const hint = cm && rev.status === 'in_review' ? approveHint(rev, meId, mode) : null;
  const overridden = rev.approvals.filter((a) => a.override);

  return (
    <section aria-labelledby="catalog-review-title" className="review-panel">
      <div className="section-head">
        <h2 id="catalog-review-title">{t('review.title')}</h2>
        <span className={`badge${rev.approvals.length >= required ? ' status-approved' : ''}`}>
          {t('review.approvals', { x: rev.approvals.length, y: required })}
        </span>
      </div>
      <p className="muted small">
        {solo ? t('catalog.review.soloNote') : t('catalog.review.teamNote')}
      </p>
      {rev.approvals.length > 0 && (
        <ul className="plain reviewers">
          {rev.approvals.map((a) => (
            <li key={a.userId}>
              {a.displayName}{' '}
              <span className="badge status-approved">
                {t('review.approvedAt', { date: formatDate(a.approvedAt) })}
              </span>{' '}
              <ChatBadge origin={a.viaChat} />
            </li>
          ))}
        </ul>
      )}
      {overridden.length > 0 && (
        <div className="alert warn" role="note">
          <span className="badge status-approved">{t('review.soloOverrideBadge')}</span>
          <ul className="plain">
            {overridden.map((a) => (
              <li key={a.userId}>
                {t('review.overrideBy', { who: a.displayName, date: formatDate(a.approvedAt) })}{' '}
                <q>{a.overrideReason}</q>
              </li>
            ))}
          </ul>
        </div>
      )}
      {rev.status === 'in_review' && !cm && (
        <p className="muted small">{t('catalog.review.cmOnly')}</p>
      )}
      {hint && (
        <p className="muted small" role="note">
          {t(hint === 'author' ? 'catalog.review.authorHint' : 'catalog.review.alreadyApproved')}
        </p>
      )}
      {canApproveCatalog(rev, meId, cm, mode) && (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={approve.isPending}
            onClick={() => {
              setMissing(null);
              approve.mutate(undefined);
            }}
          >
            {t('spec.approve')}
          </button>
        </div>
      )}
      {gate ? (
        <div className={`alert ${overridable ? 'warn' : 'error'}`} role="alert">
          <strong>{overridable ? t('review.soloOpenPoints') : t('review.blocked')}</strong>
          <ul className="plain">
            {gate.openComments.map((c) => {
              const label = c.anchor
                ? t('review.blockedCommentAt', { anchor: catalogAnchorLabel(c.anchor) })
                : t('review.blockedComment', { id: c.id });
              return (
                <li key={c.id}>
                  <a
                    href={`#${threadDomId(c.id)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      const ids = [
                        threadDomId(c.id),
                        commentDomId(c.id),
                        ...(c.anchor ? [catalogAnchorDomId(c.anchor)] : []),
                      ];
                      if (c.anchor && onReveal) {
                        onReveal(c.anchor);
                        // The detail renders on the next frame.
                        requestAnimationFrame(() =>
                          requestAnimationFrame(() => setMissing(focusFirst(ids) ? null : label)),
                        );
                      } else setMissing(focusFirst(ids) ? null : label);
                    }}
                  >
                    {label}
                  </a>
                </li>
              );
            })}
          </ul>
          {overridable ? (
            <>
              <p>{t('review.soloHint')}</p>
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={approve.isPending}
                  onClick={() => setOverriding(true)}
                >
                  {t('review.overrideApprove')}
                </button>
              </div>
            </>
          ) : (
            approve.error instanceof ApiError &&
            approve.error.problem.hint && (
              <p>
                <span className="muted">{t('error.hint')}:</span> {approve.error.problem.hint}
              </p>
            )
          )}
          {missing && <p className="small">{t('catalog.review.notShown', { id: missing })}</p>}
        </div>
      ) : (
        <ConflictOrError
          error={approve.error}
          message={t('conflict.revision')}
          onReload={() => {
            approve.reset();
            onReload();
          }}
        />
      )}
      {overriding && (
        <OverrideDialog
          pending={approve.isPending}
          error={gate ? null : approve.error}
          onConfirm={(reason) => approve.mutate(reason)}
          onClose={() => setOverriding(false)}
        />
      )}
    </section>
  );
}
