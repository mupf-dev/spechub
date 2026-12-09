import { useMemo } from 'react';
import { ApiError } from '../api/client';
import type { ChangeKind, Priority, ProjectRole, RevisionStatus } from '../api/types';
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

export function StatusBadge({ status }: { status: RevisionStatus }) {
  return <span className={`badge status-${status}`}>{statusLabel(status)}</span>;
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
