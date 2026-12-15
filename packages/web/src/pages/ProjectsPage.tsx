import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { ProjectView } from '../api/types';
import { ErrorBox, Loading, roleLabel } from '../components/common';
import { useShortcuts } from '../components/shortcuts';
import { formatDate, t } from '../i18n';
import { initials } from '../lib/shell';
import { inboxCountQuery } from './InboxPage';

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
    <section className="detail-page list-page">
      <div className="page-head">
        <h1 className="page-title">{t('projects.title')}</h1>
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
          <ul className="project-cards plain">
            {projects.data.items.map((p) => (
              <ProjectCard key={p.key} p={p} />
            ))}
          </ul>
        ))}
    </section>
  );
}

/** Project as a card: initials, name, key, role, description and counts (design C). */
function ProjectCard({ p }: { p: ProjectView }) {
  // Same cache keys as the sidebar counters and the project overview.
  const specs = useQuery({
    queryKey: ['specs', p.key, false],
    queryFn: () => api.specs(p.key, false),
    staleTime: 30_000,
  });
  const decisions = useQuery({
    queryKey: ['decisions', p.key, {}],
    queryFn: () => api.decisions(p.key, {}),
    staleTime: 30_000,
  });
  const plans = useQuery({
    queryKey: ['plans', p.key, '', false],
    queryFn: () => api.plans(p.key, {}),
    staleTime: 30_000,
  });
  // Shared with the sidebar badge: one request for all cards.
  const inbox = useQuery(inboxCountQuery);
  const todo = inbox.data?.byProject[p.key] ?? 0;
  const path = `/projects/${encodeURIComponent(p.key)}`;
  const stale = plans.data?.filter((x) => x.stale).length ?? 0;
  const stat = (n: number | undefined, label: string) => (
    <span className="pc-stat">
      <b>{n ?? '–'}</b> {label}
    </span>
  );
  return (
    <li className="project-card">
      <div className="pc-head">
        <span className="proj-avatar" aria-hidden="true">
          {initials(p.name)}
        </span>
        <span className="pc-title">
          <Link to={path} className="pc-name">
            {p.name}
          </Link>
          <span className="muted small">
            <code>{p.key}</code>
            {p.myRole && ` · ${roleLabel(p.myRole)}`}
          </span>
        </span>
      </div>
      {p.description && <p className="pc-desc clamp2">{p.description}</p>}
      <p className="pc-stats">
        {stat(specs.data?.items.length, t('project.tab.specs'))}
        {stat(decisions.data?.items.length, t('project.tab.decisions'))}
        {stat(plans.data?.length, t('project.tab.plans'))}
        {todo > 0 && (
          <Link to="/inbox" className="badge status-in_review pc-todo">
            {t('inbox.projectCount', { n: todo })}
          </Link>
        )}
        {stale > 0 && (
          <span className="badge st-stale">
            <span className="badge-glyph" aria-hidden="true">
              !
            </span>
            {t('overview.stale', { n: stale })}
          </span>
        )}
      </p>
      <p className="muted small pc-foot">
        {t('projects.created')} {formatDate(p.createdAt)}
      </p>
    </li>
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
