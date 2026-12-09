import { lazy, Suspense, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { TASK_STATUSES, type PlanSummary, type ProjectView } from '../api/types';
import { ErrorBox, Loading, StatusBadge } from '../components/common';
import { useShortcuts } from '../components/shortcuts';
import { StaleBadge, taskStatusLabel } from '../components/tasks';
import { formatDate, t } from '../i18n';
import { compareKeys, specPath } from '../lib/decision';
import { isContributor } from '../lib/review';
import { planPath, planTaskCounts } from '../lib/tasks';

const MarkdownField = lazy(() => import('../components/MarkdownField'));

/**
 * Plans tab (REQ-1.9): list with spec/revision, stale badge and task counts, filter by spec and
 * stale; "Plan anlegen" for an approved revision. Prefill via `?tab=plans&create=1&spec=SPEC-n`.
 */
export function PlansTab({ project }: { project: ProjectView }) {
  const key = project.key;
  const [params, setParams] = useSearchParams();
  const creating = params.get('create') === '1';
  const prefillSpec = params.get('spec') ?? '';
  const [specFilter, setSpecFilter] = useState('');
  const [staleOnly, setStaleOnly] = useState(false);
  const setCreating = (on: boolean) =>
    setParams(on ? { tab: 'plans', create: '1' } : { tab: 'plans' }, { replace: true });

  const plans = useQuery({
    queryKey: ['plans', key, specFilter, staleOnly],
    queryFn: () =>
      api.plans(key, { spec: specFilter || undefined, stale: staleOnly ? true : undefined }),
  });
  const specs = useQuery({ queryKey: ['specs', key, false], queryFn: () => api.specs(key, false) });
  const writer = isContributor(project.myRole);

  useShortcuts(
    writer ? [{ keys: 'n', label: 'shortcuts.newPlan', run: () => setCreating(true) }] : [],
    [writer],
  );

  const sorted = [...(plans.data ?? [])].sort((a, b) => compareKeys(b.key, a.key));

  return (
    <div>
      <div className="toolbar">
        {writer && (
          <button type="button" onClick={() => setCreating(!creating)} aria-expanded={creating}>
            {t('plans.new')}
          </button>
        )}
        <label className="inline">
          {t('plans.filterSpec')}
          <select value={specFilter} onChange={(e) => setSpecFilter(e.target.value)}>
            <option value="">{t('decisions.all')}</option>
            {(specs.data?.items ?? []).map((s) => (
              <option key={s.key} value={s.key}>
                {s.key} – {s.title}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={staleOnly}
            onChange={(e) => setStaleOnly(e.target.checked)}
          />
          {t('plans.staleOnly')}
        </label>
      </div>
      {creating && writer && (
        <CreatePlan project={key} prefillSpec={prefillSpec} onDone={() => setCreating(false)} />
      )}
      {plans.isPending && <Loading />}
      <ErrorBox error={plans.error} onRetry={() => void plans.refetch()} />
      {plans.data &&
        (sorted.length === 0 ? (
          <p className="muted">
            {specFilter || staleOnly ? t('plans.noneFiltered') : t('plans.none')}
          </p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('spec.key')}</th>
                <th>{t('plan.title')}</th>
                <th>{t('plan.spec')}</th>
                <th>{t('plan.revision')}</th>
                <th>{t('plans.tasks')}</th>
                <th>{t('projects.created')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((p) => (
                <PlanRow key={p.key} project={key} p={p} />
              ))}
            </tbody>
          </table>
        ))}
    </div>
  );
}

function PlanRow({ project, p }: { project: string; p: PlanSummary }) {
  const counts = planTaskCounts(p);
  return (
    <tr>
      <td>
        <Link to={planPath(project, p.key)}>
          <code>{p.key}</code>
        </Link>
      </td>
      <td>
        <Link to={planPath(project, p.key)}>{p.title}</Link>
        {p.stale && <StaleBadge since={p.staleSince} />}
      </td>
      <td>
        <Link to={specPath(project, p.spec)}>
          <code>{p.spec}</code>
        </Link>
      </td>
      <td>
        <Link to={`${specPath(project, p.spec)}?revision=${p.revision}`}>r{p.revision}</Link>
        {p.latestApprovedRevision != null && p.latestApprovedRevision !== p.revision && (
          <span className="muted small">
            {' '}
            ({t('plans.latest', { n: p.latestApprovedRevision })})
          </span>
        )}
      </td>
      <td>
        {counts ? (
          <span
            title={TASK_STATUSES.map((s) => `${taskStatusLabel(s)}: ${counts.byStatus[s]}`).join(
              ' · ',
            )}
          >
            {t('plans.taskCounts', { done: counts.done, total: counts.total })}
          </span>
        ) : (
          '–'
        )}
      </td>
      <td className="nowrap">{formatDate(p.createdAt)}</td>
    </tr>
  );
}

function CreatePlan({
  project,
  prefillSpec,
  onDone,
}: {
  project: string;
  prefillSpec: string;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [spec, setSpec] = useState(prefillSpec);
  const [revision, setRevision] = useState<number | ''>('');
  const [title, setTitle] = useState('');
  const [approach, setApproach] = useState('');
  const specs = useQuery({
    queryKey: ['specs', project, false],
    queryFn: () => api.specs(project, false),
  });
  const approvedSpecs = (specs.data?.items ?? []).filter((s) => s.latestApprovedRevision !== null);
  const revisions = useQuery({
    queryKey: ['revisions', project, spec],
    queryFn: () => api.revisions(project, spec),
    enabled: !!spec,
  });
  const approvedRevs = (revisions.data?.items ?? [])
    .filter((r) => r.status === 'approved' || r.status === 'superseded')
    .sort((a, b) => b.number - a.number);
  const latest = approvedRevs.find((r) => r.status === 'approved') ?? approvedRevs[0];
  const rev = revision === '' ? latest?.number : revision;

  const create = useMutation({
    mutationFn: () =>
      api.createPlan(project, {
        spec,
        ...(rev !== undefined ? { revision: rev } : {}),
        title: title.trim(),
        ...(approach.trim() ? { approach } : {}),
      }),
    onSuccess: async (p) => {
      qc.setQueryData(['plan', project, p.key], p);
      await qc.invalidateQueries({ queryKey: ['plans', project] });
      onDone();
      navigate(planPath(project, p.key));
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (spec && title.trim()) create.mutate();
  };

  return (
    <form
      className="card form wide"
      onSubmit={submit}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
    >
      <h2>{t('plans.new')}</h2>
      <p className="muted small">{t('plans.newHint')}</p>
      <label>
        {t('plan.spec')}
        <select
          value={spec}
          onChange={(e) => {
            setSpec(e.target.value);
            setRevision('');
          }}
          required
          autoFocus={!prefillSpec}
        >
          <option value="">{t('links.pickSpec')}</option>
          {approvedSpecs.map((s) => (
            <option key={s.key} value={s.key}>
              {s.key} – {s.title}
            </option>
          ))}
        </select>
      </label>
      {specs.data && approvedSpecs.length === 0 && (
        <p className="muted small">{t('plans.noApprovedSpecs')}</p>
      )}
      {spec && (
        <label>
          {t('plan.revision')}
          <select value={rev ?? ''} onChange={(e) => setRevision(Number(e.target.value))} required>
            {approvedRevs.map((r) => (
              <option key={r.number} value={r.number}>
                r{r.number}
                {r.status === 'superseded' ? ` (${t('status.superseded')})` : ''}
              </option>
            ))}
          </select>
          {rev !== undefined && (
            <span className="small">
              <StatusBadge
                status={approvedRevs.find((r) => r.number === rev)?.status ?? 'approved'}
              />
            </span>
          )}
        </label>
      )}
      <ErrorBox error={revisions.error} />
      <label>
        {t('plan.title')}
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          maxLength={300}
          autoFocus={!!prefillSpec}
        />
      </label>
      <Suspense fallback={<Loading />}>
        <MarkdownField label={t('plan.approach')} value={approach} onChange={setApproach} />
      </Suspense>
      <ErrorBox error={create.error} />
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={create.isPending || !spec || !title.trim() || rev === undefined}
        >
          {t('common.create')}
        </button>
        <button type="button" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
