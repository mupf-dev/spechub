import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { ErrorBox, Loading, roleLabel } from '../components/common';
import { useShortcuts } from '../components/shortcuts';
import { formatDate, t } from '../i18n';

export function ProjectsPage() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const [creating, setCreating] = useState(false);
  // „Neu → Projekt“ in the top bar links here with ?create=1.
  const [params, setParams] = useSearchParams();
  const createParam = params.get('create') === '1';
  useEffect(() => {
    if (!createParam) return;
    setCreating(true);
    setParams({}, { replace: true });
  }, [createParam, setParams]);
  useShortcuts([{ keys: 'n', label: 'shortcuts.newProject', run: () => setCreating(true) }], []);

  return (
    <section>
      <div className="page-head">
        <h1>{t('projects.title')}</h1>
        <button type="button" onClick={() => setCreating((c) => !c)} aria-expanded={creating}>
          {t('projects.new')}
        </button>
      </div>
      {creating && <CreateProject onDone={() => setCreating(false)} />}
      {projects.isPending && <Loading />}
      <ErrorBox error={projects.error} onRetry={() => void projects.refetch()} />
      {projects.data &&
        (projects.data.items.length === 0 ? (
          <p className="muted">{t('projects.none')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('projects.key')}</th>
                <th>{t('projects.name')}</th>
                <th>{t('projects.description')}</th>
                <th>{t('projects.myRole')}</th>
                <th>{t('projects.created')}</th>
              </tr>
            </thead>
            <tbody>
              {projects.data.items.map((p) => (
                <tr key={p.key}>
                  <td>
                    <Link to={`/projects/${encodeURIComponent(p.key)}`}>
                      <code>{p.key}</code>
                    </Link>
                  </td>
                  <td>
                    <Link to={`/projects/${encodeURIComponent(p.key)}`}>{p.name}</Link>
                  </td>
                  <td className="clip">{p.description}</td>
                  <td>{p.myRole ? roleLabel(p.myRole) : '–'}</td>
                  <td>{formatDate(p.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
    </section>
  );
}

function CreateProject({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: () => api.createProject({ key: key.trim(), name: name.trim(), description }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['projects'] });
      onDone();
      navigate(`/projects/${encodeURIComponent(p.key)}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form className="card form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone()}>
      <h2>{t('projects.new')}</h2>
      <label>
        {t('projects.key')}
        <input
          value={key}
          onChange={(e) => setKey(e.target.value.toUpperCase())}
          required
          pattern="[A-Z][A-Z0-9]{1,15}"
          title={t('projects.keyRule')}
          autoFocus
        />
        <small className="muted">{t('projects.keyRule')}</small>
      </label>
      <label>
        {t('projects.name')}
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
      </label>
      <label>
        {t('projects.description')}
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
      </label>
      <ErrorBox error={create.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending}>
          {t('common.create')}
        </button>
        <button type="button" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
