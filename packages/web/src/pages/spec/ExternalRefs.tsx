import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type RefTarget } from '../../api/client';
import type { ProjectRole } from '../../api/types';
import { ErrorBox, Loading } from '../../components/common';
import { formatDate, t } from '../../i18n';

const canWrite = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';

/** External references of a spec or task (REQ-1.24): list, add (contributor+), remove. */
export function ExternalRefs({
  project,
  target,
  role,
}: {
  project: string;
  target: RefTarget;
  role: ProjectRole | null | undefined;
}) {
  const qc = useQueryClient();
  const qk = ['externalRefs', project, 'task' in target ? target.task : target.spec];
  const refs = useQuery({ queryKey: qk, queryFn: () => api.externalRefs(project, target) });
  const [adding, setAdding] = useState(false);
  const [system, setSystem] = useState('');
  const [type, setType] = useState('');
  const [url, setUrl] = useState('');
  const [externalId, setExternalId] = useState('');

  const add = useMutation({
    mutationFn: () =>
      api.addExternalRef(project, target, {
        system: system.trim(),
        type: type.trim(),
        url: url.trim(),
        ...(externalId.trim() ? { externalId: externalId.trim() } : {}),
      }),
    onSuccess: async () => {
      setSystem('');
      setType('');
      setUrl('');
      setExternalId('');
      setAdding(false);
      await qc.invalidateQueries({ queryKey: qk });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeExternalRef(project, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk }),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };

  return (
    <section className="spec-section" aria-labelledby="sec-refs">
      <div className="section-head">
        <h2 id="sec-refs">{t('refs.title')}</h2>
        {canWrite(role) && (
          <button
            type="button"
            className="ghost"
            aria-expanded={adding}
            onClick={() => setAdding((a) => !a)}
          >
            {t('refs.add')}
          </button>
        )}
      </div>
      {refs.isPending && <Loading />}
      <ErrorBox error={refs.error} onRetry={() => void refs.refetch()} />
      <ErrorBox error={remove.error} />
      {refs.data &&
        (refs.data.length === 0 ? (
          <p className="muted empty">{t('refs.none')}</p>
        ) : (
          <table className="table compact">
            <thead>
              <tr>
                <th>{t('refs.system')}</th>
                <th>{t('refs.type')}</th>
                <th>{t('refs.externalId')}</th>
                <th>{t('refs.url')}</th>
                <th>{t('projects.created')}</th>
                {canWrite(role) && <th>{t('common.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {refs.data.map((r) => (
                <tr key={r.id}>
                  <td>{r.system}</td>
                  <td>{r.type}</td>
                  <td>{r.externalId ?? '–'}</td>
                  <td className="clip">
                    {/^https?:\/\//i.test(r.url) ? (
                      <a href={r.url} target="_blank" rel="noopener noreferrer nofollow">
                        {r.url}
                      </a>
                    ) : (
                      r.url
                    )}
                  </td>
                  <td className="nowrap">{formatDate(r.createdAt)}</td>
                  {canWrite(role) && (
                    <td>
                      <button
                        type="button"
                        className="danger"
                        disabled={remove.isPending}
                        onClick={() =>
                          window.confirm(
                            t('refs.confirmRemove', { label: r.externalId ?? r.url }),
                          ) && remove.mutate(r.id)
                        }
                      >
                        {t('refs.remove')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      {adding && (
        <form
          className="card form"
          onSubmit={submit}
          onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
        >
          <h3>{t('refs.add')}</h3>
          <label>
            {t('refs.system')}
            <input
              value={system}
              onChange={(e) => setSystem(e.target.value)}
              placeholder={t('refs.systemHint')}
              required
              maxLength={100}
              autoFocus
            />
          </label>
          <label>
            {t('refs.type')}
            <input
              value={type}
              onChange={(e) => setType(e.target.value)}
              placeholder={t('refs.typeHint')}
              required
              maxLength={100}
            />
          </label>
          <label>
            {t('refs.url')}
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              pattern="https?://.+"
              title={t('refs.urlHint')}
              required
              maxLength={2000}
            />
          </label>
          <label>
            {t('refs.externalId')}
            <input
              value={externalId}
              onChange={(e) => setExternalId(e.target.value)}
              maxLength={200}
            />
          </label>
          <ErrorBox error={add.error} />
          <div className="actions">
            <button type="submit" className="primary" disabled={add.isPending}>
              {t('common.create')}
            </button>
            <button type="button" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
