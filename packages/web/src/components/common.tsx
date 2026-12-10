import { useMemo } from 'react';
import { ApiError } from '../api/client';
import type {
  ChangeKind,
  CoverageStatus,
  DecisionScope,
  DecisionStatus,
  Priority,
  ProjectRole,
  RevisionStatus,
} from '../api/types';
import { t } from '../i18n';
import { renderMarkdown } from '../lib/markdown';

/** Shows problem `detail` and `hint` (ADR-16) for API errors, message otherwise. */
export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  let title = t('error.generic');
  let detail: string | undefined;
  let hint: string | undefined;
  let code: string | undefined;
  if (error instanceof ApiError) {
    const p = error.problem;
    title = error.status === 0 ? t('error.network') : (p.title ?? `HTTP ${error.status}`);
    detail = p.detail;
    hint = p.hint;
    code = p.code;
  } else if (error instanceof Error) {
    detail = error.message;
  }
  return (
    <div className="alert error" role="alert">
      <strong>{title}</strong>
      {code && <code className="muted"> {code}</code>}
      {detail && <p>{detail}</p>}
      {hint && (
        <p>
          <span className="muted">{t('error.hint')}:</span> {hint}
        </p>
      )}
      {onRetry && (
        <button type="button" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  );
}

export const statusLabel = (s: RevisionStatus) => t(`status.${s}` as const);
export const roleLabel = (r: ProjectRole) => t(`role.${r}` as const);
export const priorityLabel = (p: Priority) => t(`priority.${p}` as const);
export const changeLabel = (c: ChangeKind | 'criteria') => t(`change.${c}` as const);

export const decisionStatusLabel = (s: DecisionStatus) => t(`decisionStatus.${s}` as const);
export const scopeLabel = (s: DecisionScope) => t(`scope.${s}` as const);
export const coverageLabel = (s: CoverageStatus) => t(`coverage.${s}` as const);

const DECISION_LOOK: Record<DecisionStatus, { st: string; glyph: string }> = {
  accepted: { st: 'st-approved', glyph: '✓' },
  proposed: { st: 'st-draft', glyph: '◌' },
  superseded: { st: 'st-draft', glyph: '→' },
  rejected: { st: 'st-removed', glyph: '✕' },
};

/** Decision status as pill: text + glyph + tint (never colour only). */
export function DecisionStatusBadge({ status }: { status: DecisionStatus }) {
  const look = DECISION_LOOK[status] ?? { st: '', glyph: '' };
  return (
    <span className={`badge dstatus-${status} ${look.st}`}>
      {look.glyph && (
        <span className="badge-glyph" aria-hidden="true">
          {look.glyph}
        </span>
      )}
      {decisionStatusLabel(status)}
    </span>
  );
}

/** Shows the problem as 412 conflict prompt with a reload button, otherwise as error box. */
export function ConflictOrError({
  error,
  message,
  reloadLabel,
  onReload,
}: {
  error: unknown;
  message: string;
  reloadLabel?: string;
  onReload: () => void;
}) {
  if (error instanceof ApiError && error.status === 412)
    return (
      <div className="alert warn" role="alert">
        <p>{message}</p>
        <button type="button" onClick={onReload}>
          {reloadLabel ?? t('conflict.reload')}
        </button>
      </div>
    );
  return <ErrorBox error={error} />;
}

const REVISION_LOOK: Record<RevisionStatus, { st: string; glyph: string }> = {
  approved: { st: 'st-approved', glyph: '✓' },
  draft: { st: 'st-draft', glyph: '' },
  in_review: { st: 'st-review', glyph: '◔' },
  superseded: { st: 'st-draft', glyph: '→' },
  rejected: { st: 'st-removed', glyph: '✕' },
};

/** Revision status as pill: text + glyph + tint (never colour only); `label` is appended. */
export function StatusBadge({ status, label }: { status: RevisionStatus; label?: string }) {
  const look = REVISION_LOOK[status] ?? { st: '', glyph: '' };
  return (
    <span className={`badge status-${status} ${look.st}`}>
      {look.glyph && (
        <span className="badge-glyph" aria-hidden="true">
          {look.glyph}
        </span>
      )}
      {statusLabel(status)}
      {label && ` ${label}`}
    </span>
  );
}

export function ChangeBadge({ change }: { change: ChangeKind | 'criteria' }) {
  return <span className={`badge change-${change}`}>{changeLabel(change)}</span>;
}

export function Markdown({ source, className }: { source: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  if (!source.trim()) return <p className="muted empty">{t('common.empty')}</p>;
  // markdown-it runs with html: false and a link allowlist, so the output is safe to inject.
  return (
    <div className={`markdown ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: html }} />
  );
}

export function Loading() {
  return (
    <p className="muted" role="status">
      {t('common.loading')}
    </p>
  );
}
