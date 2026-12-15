import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { CatalogUpdateCheck, CatalogView } from '../../api/catalog-types';
import { ErrorBox } from '../../components/common';
import { useToast } from '../../components/toast';
import { formatDate, t } from '../../i18n';
import { parseUpdateStatus, updateStatusLabel } from '../../lib/catalog-io';
import { catalogDiffPath, catalogPath } from '../../lib/catalogs';

/**
 * Update source of a catalog (REQ-2.8, compliance managers): OSCAL JSON URL, interval, last
 * check and its result, „Jetzt prüfen“. A changed edition arrives as a draft revision by the
 * system actor; nothing is approved automatically.
 */
export function CatalogUpdateSource({ c }: { c: CatalogView }) {
  const qc = useQueryClient();
  const toast = useToast();
  const src = c.updateSource;
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(src?.url ?? '');
  const [interval, setEvery] = useState<'daily' | 'weekly'>(src?.interval ?? 'weekly');
  const [result, setResult] = useState<CatalogUpdateCheck | null>(null);
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['catalog', c.key] }),
      qc.invalidateQueries({ queryKey: ['catalogs'] }),
    ]);

  const save = useMutation({
    mutationFn: () => api.setCatalogUpdateSource(c.key, { url: url.trim(), interval }),
    onSuccess: async () => {
      await refresh();
      setEditing(false);
      toast(t('catalogUpdate.saved'));
    },
  });
  const remove = useMutation({
    mutationFn: () => api.removeCatalogUpdateSource(c.key),
    onSuccess: async () => {
      await refresh();
      setResult(null);
      setUrl('');
      toast(t('catalogUpdate.removed'));
    },
  });
  const check = useMutation({
    mutationFn: () => api.checkCatalogUpdate(c.key),
    onSuccess: async (r) => {
      setResult(r);
      await Promise.all([
        refresh(),
        qc.invalidateQueries({ queryKey: ['catalogRevision', c.key] }),
      ]);
    },
  });
  const busy = save.isPending || remove.isPending || check.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const status = parseUpdateStatus(result?.status ?? src?.lastStatus);
  const statusRev =
    status && (status.kind === 'created' || status.kind === 'pending') ? status.revision : null;
  const approved = c.latestApproved;

  return (
    <section className="side-card update-source" aria-labelledby="update-source">
      <div className="section-head">
        <h2 id="update-source">{t('catalog.updateSource')}</h2>
        {src && !editing && (
          <button type="button" className="ghost small" onClick={() => setEditing(true)}>
            {t('catalog.editInfo')}
          </button>
        )}
      </div>
      {!src && !editing && (
        <>
          <p className="muted small">{t('catalogUpdate.none')}</p>
          <button type="button" className="small" onClick={() => setEditing(true)}>
            {t('catalogUpdate.add')}
          </button>
        </>
      )}
      {editing ? (
        <form className="form" onSubmit={submit}>
          <label>
            {t('catalogUpdate.url')}
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
              maxLength={2000}
              placeholder="https://…/catalog.json"
              autoFocus
            />
            <small className="muted">{t('catalogUpdate.urlHelp')}</small>
          </label>
          <fieldset>
            <legend>{t('catalogUpdate.interval')}</legend>
            {(['daily', 'weekly'] as const).map((i) => (
              <label key={i} className="inline">
                <input
                  type="radio"
                  name="update-interval"
                  checked={interval === i}
                  onChange={() => setEvery(i)}
                />
                {t(`catalog.interval.${i}` as const)}
              </label>
            ))}
          </fieldset>
          <ErrorBox error={save.error} />
          <div className="actions">
            <button type="submit" className="primary small" disabled={busy}>
              {t('common.save')}
            </button>
            <button
              type="button"
              className="small"
              onClick={() => {
                save.reset();
                setUrl(src?.url ?? '');
                setEvery(src?.interval ?? 'weekly');
                setEditing(false);
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : (
        src && (
          <>
            <p className="small update-url">
              <span className="muted">{t('catalogUpdate.url')}</span>
              <br />
              <code className="break">{src.url}</code>
            </p>
            <dl className="meta facts small">
              <dt>{t('catalogUpdate.interval')}</dt>
              <dd>{t(`catalog.interval.${src.interval}` as const)}</dd>
              <dt>{t('catalogUpdate.lastCheck')}</dt>
              <dd>
                {src.lastCheckedAt ? formatDate(src.lastCheckedAt) : t('catalogUpdate.never')}
              </dd>
              {status && (
                <>
                  <dt>{t('catalogUpdate.lastResult')}</dt>
                  <dd className={status.kind === 'error' ? 'text-danger' : undefined}>
                    {updateStatusLabel(status)}
                    {statusRev !== null && (
                      <>
                        {' '}
                        <Link to={catalogPath(c.key, { revision: statusRev })}>
                          {t('catalogUpdate.openDraft', { n: statusRev })}
                        </Link>
                        {approved !== null && approved !== statusRev && (
                          <>
                            {' · '}
                            <Link to={catalogDiffPath(c.key, approved, statusRev)}>
                              {t('catalogUpdate.showDiff')}
                            </Link>
                          </>
                        )}
                      </>
                    )}
                  </dd>
                </>
              )}
            </dl>
            {result?.summary && (
              <p className="small" role="status">
                {t('catalogUpdate.summary', { ...result.summary })}
              </p>
            )}
            <div className="actions">
              <button
                type="button"
                className="small"
                disabled={busy}
                onClick={() => check.mutate()}
              >
                {check.isPending ? t('catalogUpdate.checking') : t('catalogUpdate.check')}
              </button>
              <button
                type="button"
                className="ghost small danger"
                disabled={busy}
                onClick={() => window.confirm(t('catalogUpdate.confirmRemove')) && remove.mutate()}
              >
                {t('catalogUpdate.remove')}
              </button>
            </div>
            <p className="muted small">{t('catalogUpdate.hint')}</p>
            <ErrorBox error={check.error ?? remove.error} />
          </>
        )
      )}
    </section>
  );
}
