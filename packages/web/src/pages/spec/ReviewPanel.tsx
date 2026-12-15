import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import type { ProjectView, SpecView } from '../../api/types';
import { anchorLabel } from '../../components/comments';
import { ConflictOrError, ErrorBox, Loading } from '../../components/common';
import { formatDate, t } from '../../i18n';
import { ChatBadge } from '../../components/chat';
import { anchorDomId, commentDomId, questionDomId, threadDomId } from '../../lib/anchors';
import {
  canOverride,
  eligibleReviewers,
  gateReasons,
  isContributor,
  isMaintainerRole,
  isSolo,
  MAX_OVERRIDE_REASON,
  overrideReason,
  overrides,
} from '../../lib/review';

/** Scrolls to and focuses the first existing element of `ids`; false if none is on the page. */
export function focusFirst(ids: string[]): boolean {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.focus({ preventScroll: true });
      return true;
    }
  }
  return false;
}

/** Dialog asking for the reason of a solo-mode override (REQ-1.28, ADR-20). */
export function OverrideDialog({
  pending,
  error,
  onConfirm,
  onClose,
}: {
  pending: boolean;
  error: unknown;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open && typeof d.showModal === 'function') d.showModal();
  }, []);
  const reason = overrideReason(text);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="override-title">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (reason) onConfirm(reason);
        }}
      >
        <h2 id="override-title">{t('review.overrideTitle')}</h2>
        <p className="small">{t('review.overrideExplain')}</p>
        <label>
          {t('review.overrideReason')}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            maxLength={MAX_OVERRIDE_REASON}
            required
            autoFocus
          />
        </label>
        {touched && !reason && (
          <p className="error small" role="alert">
            {t('review.overrideReasonRequired')}
          </p>
        )}
        <ErrorBox error={error} />
        <div className="actions">
          <button type="submit" className="primary" disabled={pending}>
            {t('review.overrideApprove')}
          </button>
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * Review panel of a revision (REQ-1.13/1.14): reviewers with approval state, approvals x/y,
 * reviewer picker and approve button with the gate reasons of `APPROVAL_BLOCKED`.
 */
export function ReviewPanel({
  project,
  s,
  onApproved,
}: {
  project: ProjectView;
  s: SpecView;
  onApproved: (s: SpecView) => Promise<void>;
}) {
  const key = project.key;
  const r = s.revision;
  const qc = useQueryClient();
  const role = project.myRole;
  const inReview = r.status === 'in_review';
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [missing, setMissing] = useState<string | null>(null);
  const [overriding, setOverriding] = useState(false);
  const solo = isSolo(project);

  const reviewKey = ['review', key, s.key, r.number];
  const review = useQuery({
    queryKey: reviewKey,
    queryFn: () => api.review(key, s.key, r.number),
    enabled: r.status !== 'draft',
  });
  const members = useQuery({
    queryKey: ['members', key],
    queryFn: () => api.members(key),
    enabled: picking,
  });
  const request = useMutation({
    mutationFn: () => api.requestReview(key, s.key, r.number, picked),
    onSuccess: async (v) => {
      qc.setQueryData(reviewKey, v);
      setPicking(false);
      await qc.invalidateQueries({ queryKey: ['myReviews'] });
    },
  });
  const approve = useMutation({
    mutationFn: (reason?: string) => api.approve(key, s.key, r.number, r.version, reason),
    onSuccess: async (v) => {
      setOverriding(false);
      await qc.invalidateQueries({ queryKey: reviewKey });
      await qc.invalidateQueries({ queryKey: ['myReviews'] });
      await onApproved(v);
    },
  });

  if (r.status === 'draft') return null;
  const v = review.data ?? null;
  const required = v?.requiredApprovals ?? project.requiredApprovals;
  const approvals = v?.approvals ?? r.approvedBy.length;
  const gate = gateReasons(approve.error);
  const overridable = solo && canOverride(approve.error, project);
  const overridden = overrides(r.approvals);

  const startPicking = () => {
    setPicked(v?.reviewers.map((x) => x.userId) ?? []);
    setPicking(true);
  };
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const jump = (ids: string[], label: string) => {
    setMissing(focusFirst(ids) ? null : label);
  };

  return (
    <section aria-labelledby="review-title" className="review-panel">
      <div className="section-head">
        <h2 id="review-title">{t('review.title')}</h2>
        <span className={`badge${approvals >= required ? ' status-approved' : ''}`}>
          {t('review.approvals', { x: approvals, y: required })}
        </span>
      </div>
      {solo && <p className="muted small">{t('review.soloNote')}</p>}
      {r.approvedWithOverride && (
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
      {r.approvals.some((a) => a.viaChat) && (
        <ul className="plain chat-approvals">
          {r.approvals
            .filter((a) => a.viaChat)
            .map((a) => (
              <li key={a.userId}>
                {a.displayName} · {t('review.approvedAt', { date: formatDate(a.approvedAt) })}{' '}
                <ChatBadge origin={a.viaChat} />
              </li>
            ))}
        </ul>
      )}
      {review.isPending && review.fetchStatus !== 'idle' && <Loading />}
      <ErrorBox error={review.error} />
      {!review.isPending && !v && <p className="muted small">{t('review.none')}</p>}
      {v && (
        <>
          <p className="muted small">
            {t('review.requestedBy', { who: v.requestedBy, date: formatDate(v.requestedAt) })}
            {!v.open && ` · ${t('review.closed')}`}
          </p>
          <h3>{t('review.reviewers')}</h3>
          <ul className="plain reviewers">
            {v.reviewers.map((x) => (
              <li key={x.userId}>
                {x.displayName}{' '}
                {x.approvedAt ? (
                  <span className="badge status-approved">
                    {t('review.approvedAt', { date: formatDate(x.approvedAt) })}
                  </span>
                ) : (
                  <span className="badge">{t('review.pending')}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {inReview && isContributor(role) && !picking && (
        <button type="button" className="small" onClick={startPicking}>
          {v?.open ? t('review.change') : t('review.request')}
        </button>
      )}
      {picking && (
        <form
          className="reviewer-picker"
          onSubmit={(e) => {
            e.preventDefault();
            if (picked.length) request.mutate();
          }}
          onKeyDown={(e) => e.key === 'Escape' && setPicking(false)}
        >
          <fieldset>
            <legend>{t('review.pick')}</legend>
            {members.isPending && <Loading />}
            <ErrorBox error={members.error} />
            {members.data && eligibleReviewers(members.data.items).length === 0 && (
              <p className="muted small">{t('review.noCandidates')}</p>
            )}
            {members.data &&
              eligibleReviewers(members.data.items).map((m, i) => (
                <label key={m.userId} className="inline">
                  <input
                    type="checkbox"
                    checked={picked.includes(m.userId)}
                    onChange={() => toggle(m.userId)}
                    autoFocus={i === 0}
                  />
                  {m.displayName}
                </label>
              ))}
          </fieldset>
          <div className="actions">
            <button
              type="submit"
              className="primary"
              disabled={!picked.length || request.isPending}
            >
              {t('review.send')}
            </button>
            <button type="button" onClick={() => setPicking(false)}>
              {t('common.cancel')}
            </button>
          </div>
          <ErrorBox error={request.error} />
        </form>
      )}

      {inReview && isMaintainerRole(role) && (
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
                ? t('review.blockedCommentAt', { anchor: anchorLabel(c.anchor) })
                : t('review.blockedComment', { id: c.id });
              return (
                <li key={`c-${c.id}`}>
                  <a
                    href={`#${threadDomId(c.id)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      jump(
                        [
                          threadDomId(c.id),
                          commentDomId(c.id),
                          ...(c.anchor ? [anchorDomId(c.anchor)] : []),
                        ],
                        label,
                      );
                    }}
                  >
                    {label}
                  </a>
                </li>
              );
            })}
            {gate.blockingQuestions.map((q) => {
              const label = t('review.blockedQuestion', { id: q.id });
              return (
                <li key={`q-${q.id}`}>
                  <a
                    href={`#${questionDomId(q.id)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      jump([questionDomId(q.id), 'questions-title'], label);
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
          {missing && <p className="small">{t('review.notFound', { id: missing })}</p>}
        </div>
      ) : (
        <ConflictOrError
          error={approve.error}
          message={t('conflict.revision')}
          onReload={() => {
            approve.reset();
            void qc.invalidateQueries({ queryKey: ['spec', key, s.key] });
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
