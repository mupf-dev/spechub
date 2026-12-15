import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { CatalogImportPreview } from '../../api/catalog-types';
import { ErrorBox } from '../../components/common';
import { formatDate, t } from '../../i18n';
import {
  checkOscalFile,
  formatBytes,
  importKey,
  importTargetExists,
  OSCAL_LARGE_BYTES,
} from '../../lib/catalog-io';
import { catalogPath, validCatalogKey } from '../../lib/catalogs';

type Picked = { name: string; size: number; text: string };

/**
 * „OSCAL importieren“ (REQ-2.7): choose an OSCAL catalog JSON, check it on the server (counts,
 * suggested key, existing catalog → new draft), then import and open the draft. Files up to
 * 64 MiB; NIST SP 800-53 (~10 MB) takes a few seconds, so each step shows a busy state.
 */
export function CatalogImport({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const inputId = useId();
  const catalogs = useQuery({ queryKey: ['catalogs'], queryFn: () => api.catalogs() });
  const [file, setFile] = useState<Picked | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');

  const preview = useMutation({
    mutationFn: (text: string) => api.previewCatalogImport(text),
    onSuccess: (p: CatalogImportPreview) => setKey(p.catalog),
  });
  const run = useMutation({
    mutationFn: (a: { text: string; catalog: string; note: string }) =>
      api.importCatalog({
        catalog: a.catalog,
        oscal: a.text,
        ...(a.note.trim() ? { note: a.note.trim() } : {}),
      }),
    onSuccess: async (v) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['catalogs'] }),
        qc.invalidateQueries({ queryKey: ['catalog', v.catalog] }),
        qc.invalidateQueries({ queryKey: ['catalogTemplates'] }),
      ]);
      onClose();
      navigate(catalogPath(v.catalog, { revision: v.number }));
    },
  });

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setFile(null);
    setFileError(null);
    preview.reset();
    run.reset();
    if (!f) return;
    const problem = checkOscalFile(f);
    if (problem) {
      setFileError(t(problem, { max: formatBytes(64 * 1024 * 1024) }));
      return;
    }
    setReading(true);
    try {
      const text = await f.text();
      setFile({ name: f.name, size: f.size, text });
      preview.mutate(text);
    } catch {
      setFileError(t('catalogImport.file.unreadable'));
    } finally {
      setReading(false);
    }
  };

  const p = preview.data;
  const target = p ? importKey(key, p.suggestedKey) : '';
  const keyOk = validCatalogKey(target);
  const exists = p
    ? catalogs.data
      ? importTargetExists(target, catalogs.data)
      : target === p.catalog && p.exists
    : false;
  const busy = reading || preview.isPending || run.isPending;
  const large = (file?.size ?? 0) >= OSCAL_LARGE_BYTES;
  const step = reading
    ? t('catalogImport.busy.reading')
    : preview.isPending
      ? t('catalogImport.busy.checking')
      : run.isPending
        ? t('catalogImport.busy.importing')
        : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (file && p && keyOk) run.mutate({ text: file.text, catalog: target, note });
  };

  return (
    <form
      className="card form catalog-import"
      onSubmit={submit}
      aria-busy={busy}
      onKeyDown={(e) => e.key === 'Escape' && !busy && onClose()}
    >
      <h2>{t('catalogImport.title')}</h2>
      <p className="muted small">{t('catalogImport.intro')}</p>
      <label htmlFor={inputId}>{t('catalogImport.file')}</label>
      <input
        id={inputId}
        type="file"
        accept=".json,application/json"
        onChange={(e) => void pick(e)}
        disabled={busy}
        autoFocus
      />
      {file && (
        <p className="muted small">
          {file.name} · {formatBytes(file.size)}
        </p>
      )}
      {fileError && (
        <p className="alert error" role="alert">
          {fileError}
        </p>
      )}
      {step && (
        <p className="import-busy" role="status">
          <span className="spinner" aria-hidden="true" /> {step}
          {large && <span className="muted small"> {t('catalogImport.busy.large')}</span>}
        </p>
      )}
      <ErrorBox error={preview.error} />

      {p && (
        <section className="import-preview" aria-labelledby="import-preview-title">
          <h3 id="import-preview-title">{t('catalogImport.preview')}</h3>
          <dl className="meta facts small">
            <dt>{t('catalogs.titleField')}</dt>
            <dd>{p.title}</dd>
            <dt>{t('catalogImport.version')}</dt>
            <dd>{p.version || '–'}</dd>
            {p.published && (
              <>
                <dt>{t('catalogImport.published')}</dt>
                <dd>{formatDate(p.published)}</dd>
              </>
            )}
            <dt>{t('catalogImport.oscalVersion')}</dt>
            <dd>{p.oscalVersion}</dd>
            <dt>{t('catalogImport.content')}</dt>
            <dd>
              {t('catalog.counts', {
                groups: p.counts.groups,
                controls: p.counts.controls,
                withdrawn: p.counts.withdrawn,
              })}
            </dd>
          </dl>
          <label>
            {t('catalogs.key')}
            <input
              value={key}
              onChange={(e) => setKey(e.target.value.toUpperCase())}
              placeholder={p.suggestedKey}
              pattern="[A-Z][A-Z0-9]{1,11}"
              maxLength={12}
              aria-invalid={!keyOk}
              aria-describedby="import-target"
              disabled={run.isPending}
            />
            <small className="muted">{t('catalogs.keyRule')}</small>
          </label>
          <p id="import-target" className={`alert ${exists ? 'warn' : 'info'}`} role="note">
            {exists
              ? t('catalogImport.target.exists', { key: target })
              : t('catalogImport.target.new', { key: target })}
          </p>
          <label>
            {t('catalogImport.note')}
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={5000}
              placeholder={t('catalogImport.notePlaceholder')}
              disabled={run.isPending}
            />
          </label>
        </section>
      )}
      <ErrorBox error={run.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={!p || !keyOk || busy}>
          {exists ? t('catalogImport.confirmDraft') : t('catalogImport.confirmNew')}
        </button>
        <button type="button" onClick={onClose} disabled={run.isPending}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
