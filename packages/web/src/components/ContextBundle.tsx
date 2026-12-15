import { useReducer, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { t } from '../i18n';
import { bundleMarkdown, initialPreview, previewReducer, type PreviewMode } from '../lib/agents';
import { bundleControls } from '../lib/compliance';
import { ErrorBox, Loading, Markdown } from './common';
import { Dialog } from './Dialog';
import { useShortcuts } from './shortcuts';
import { copyText, useToast } from './toast';

type Target = { task: string } | { spec: string; revision?: number };

/**
 * "Kontext für Agenten kopieren" (REQ-1.21): fetches the Markdown context bundle, copies it and
 * offers a preview with rendered/raw toggle. Registers the shortcut `k`.
 */
export function ContextBundleActions({ project, target }: { project: string; target: Target }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [preview, dispatch] = useReducer(previewReducer, initialPreview);
  const queryKey = [
    'context',
    project,
    'task' in target ? `task:${target.task}` : `spec:${target.spec}`,
    'task' in target ? null : (target.revision ?? null),
  ];
  const queryFn = async () => bundleMarkdown(await api.context(project, target));
  const load = () => qc.fetchQuery({ queryKey, queryFn, staleTime: 0 });

  const copy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const md = await load();
      const ok = await copyText(md);
      toast(ok ? t('context.copied') : t('context.copyFailed'), ok ? 'ok' : 'error');
    } catch (e) {
      const msg = e instanceof ApiError ? (e.problem.detail ?? e.message) : String(e);
      toast(t('context.loadFailed', { msg }), 'error');
    } finally {
      setBusy(false);
    }
  };

  useShortcuts(
    [{ keys: 'k', label: 'shortcuts.copyContext', run: () => void copy() }],
    [project, JSON.stringify(target), busy],
  );

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void copy()}>
        {t('context.copy')} <kbd>k</kbd>
      </button>
      <button type="button" className="ghost" onClick={() => dispatch({ type: 'open' })}>
        {t('context.show')}
      </button>
      {preview.open && (
        <ContextPreview
          queryKey={queryKey}
          queryFn={queryFn}
          mode={preview.mode}
          onMode={(mode) => dispatch({ type: 'mode', mode })}
          onCopy={() => void copy()}
          onClose={() => dispatch({ type: 'close' })}
        />
      )}
    </>
  );
}

function ContextPreview({
  queryKey,
  queryFn,
  mode,
  onMode,
  onCopy,
  onClose,
}: {
  queryKey: unknown[];
  queryFn: () => Promise<string>;
  mode: PreviewMode;
  onMode: (m: PreviewMode) => void;
  onCopy: () => void;
  onClose: () => void;
}) {
  const bundle = useQuery({ queryKey, queryFn, staleTime: 0, retry: false });
  return (
    <Dialog title={t('context.title')} onClose={onClose} className="wide-dialog">
      <div className="toolbar">
        <div className="seg" role="group" aria-label={t('context.view')}>
          <button
            type="button"
            aria-pressed={mode === 'rendered'}
            onClick={() => onMode('rendered')}
          >
            {t('context.rendered')}
          </button>
          <button type="button" aria-pressed={mode === 'raw'} onClick={() => onMode('raw')}>
            {t('context.raw')}
          </button>
        </div>
        <button type="button" onClick={onCopy} disabled={bundle.data === undefined}>
          {t('context.copy')}
        </button>
      </div>
      <ErrorBox error={bundle.error} onRetry={() => void bundle.refetch()} />
      {bundle.isPending && <Loading />}
      {bundle.data !== undefined && <BundleControlsNote markdown={bundle.data} />}
      {bundle.data !== undefined &&
        (mode === 'rendered' ? (
          <div className="bundle-preview">
            <Markdown source={bundle.data} />
          </div>
        ) : (
          <pre className="bundle-preview raw">{bundle.data}</pre>
        ))}
      <div className="actions">
        <button type="button" onClick={onClose} autoFocus>
          {t('common.close')}
        </button>
      </div>
    </Dialog>
  );
}

/** Compliance controls the bundle carries (`## Controls`, REQ-2.10/2.12), as one summary line. */
function BundleControlsNote({ markdown }: { markdown: string }) {
  const controls = bundleControls(markdown);
  if (controls.length === 0) return null;
  const mapped = controls.filter((c) => !c.projectWide).length;
  return (
    <p className="bundle-controls small" role="note">
      <strong>{t('context.controls', { n: controls.length })}</strong>{' '}
      <span className="muted">
        {t('context.controlsSplit', { mapped, project: controls.length - mapped })}
      </span>{' '}
      {controls.map((c) => (
        <span
          key={`${c.catalog}/${c.id}`}
          className={`tag${c.deviation === 'overdue' ? ' tag-overdue' : ''}`}
          title={c.title}
        >
          {c.catalog} {c.id}
          {c.deviation === 'active' && ` · ${t('compliance.status.deviation')}`}
          {c.deviation === 'overdue' && ` · ${t('compliance.devState.overdue')}`}
          {c.stale && ` · ${t('compliance.stale')}`}
        </span>
      ))}
    </p>
  );
}
