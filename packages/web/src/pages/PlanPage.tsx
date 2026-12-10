import { lazy, Suspense, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { PlanView } from '../api/types';
import { ConflictOrError, ErrorBox, Loading, Markdown } from '../components/common';
import { Crumbs, PageTitle, ProgressMeter } from '../components/page';
import { useShortcuts } from '../components/shortcuts';
import { RefChip, TaskChips } from '../components/refs';
import { StaleBadge, TaskBoard } from '../components/tasks';
import type { TaskFormValue } from '../components/TaskForm';
import { formatDate, t } from '../i18n';
import { historyPath } from '../lib/audit';
import { specPath } from '../lib/decision';
import { isContributor, isMaintainerRole } from '../lib/review';
import {
  changedRequirementKeys,
  planObjectId,
  plansTabPath,
  taskPath,
  type BoardLayout,
} from '../lib/tasks';

const MarkdownField = lazy(() => import('../components/MarkdownField'));
const TaskForm = lazy(() => import('../components/TaskForm'));

const LAYOUT_KEY = 'spechub.boardLayout';
function loadLayout(): BoardLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'columns';
  } catch {
    return 'columns';
  }
}

const emptyTask = (): TaskFormValue => ({
  title: '',
  description: '',
  requirements: [],
  criteria: [],
  dependsOn: [],
});

/** Plan page (REQ-1.9): approach, stale banner + rebase, task board, create task. */
export function PlanPage() {
  const { key = '', plan = '' } = useParams();
  const qc = useQueryClient();
  const project = useQuery({ queryKey: ['project', key], queryFn: () => api.project(key) });
  const query = useQuery({ queryKey: ['plan', key, plan], queryFn: () => api.plan(key, plan) });
  const p = query.data;
  const role = project.data?.myRole;
  const writer = isContributor(role);
  const [layout, setLayoutState] = useState<BoardLayout>(loadLayout);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const setLayout = (l: BoardLayout) => {
    setLayoutState(l);
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      // storage unavailable
    }
  };

  const content = useQuery({
    queryKey: ['spec', key, p?.spec, p?.revision],
    queryFn: () => api.revision(key, p!.spec, p!.revision),
    enabled: !!p && creating,
  });
  const behind = !!p && p.latestApprovedRevision !== null && p.latestApprovedRevision > p.revision;
  const diff = useQuery({
    queryKey: ['diff', key, p?.spec, p?.revision, p?.latestApprovedRevision],
    queryFn: () => api.diff(key, p!.spec, p!.revision, p!.latestApprovedRevision!),
    enabled: behind,
  });

  const adopt = async (v: PlanView) => {
    qc.setQueryData(['plan', key, plan], v);
    await qc.invalidateQueries({ queryKey: ['plans', key] });
  };
  const rebase = useMutation({
    mutationFn: (force: boolean) => api.rebasePlan(key, plan, p!.version, force),
    onSuccess: adopt,
  });
  const createTask = useMutation({
    mutationFn: (v: TaskFormValue) => api.createTask(key, plan, v),
    onSuccess: async (x) => {
      qc.setQueryData(['task', key, x.key], x);
      setCreating(false);
      setCreated(x.key);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['plan', key, plan] }),
        qc.invalidateQueries({ queryKey: ['plans', key] }),
        qc.invalidateQueries({ queryKey: ['coverage', key] }),
        qc.invalidateQueries({ queryKey: ['reqTrace', key] }),
      ]);
    },
  });

  useShortcuts(
    [
      ...(writer && !creating
        ? [{ keys: 'n', label: 'shortcuts.newTask' as const, run: () => setCreating(true) }]
        : []),
      ...(writer && !editing
        ? [{ keys: 'e', label: 'shortcuts.editPlan' as const, run: () => setEditing(true) }]
        : []),
      {
        keys: 'v',
        label: 'shortcuts.boardLayout' as const,
        run: () => setLayout(layout === 'columns' ? 'list' : 'columns'),
      },
    ],
    [writer, creating, editing, layout],
  );

  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorBox error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  const staleTasks = v.tasks.filter((x) => x.stale).map((x) => x.key);
  const changed = diff.data ? changedRequirementKeys(diff.data) : [];
  // Requirements removed in the latest approved revision and texts there (chips with state).
  const removedKeys = new Set(
    (diff.data?.requirements ?? []).filter((r) => r.change === 'removed').map((r) => r.key),
  );
  const latestTexts = new Map(
    (diff.data?.requirements ?? []).map((r) => [r.key, r.after?.text ?? ''] as const),
  );
  const target = v.latestApprovedRevision;

  return (
    <section className="detail-page">
      <header className="page-head-c">
        <Crumbs
          items={[
            { label: t('nav.projects'), to: '/projects' },
            { label: key, to: `/projects/${encodeURIComponent(key)}` },
            { label: t('project.tab.plans'), to: plansTabPath(key) },
            { label: v.key },
          ]}
        />
        <PageTitle objKey={v.key}>{v.title}</PageTitle>
        <div className="meta-row">
          {v.stale && <StaleBadge since={v.staleSince} />}
          <span className="meta">
            {t('plan.spec')}{' '}
            <Link to={specPath(key, v.spec)}>
              <code>{v.spec}</code>
            </Link>{' '}
            <Link to={`${specPath(key, v.spec)}?revision=${v.revision}`}>r{v.revision}</Link>
            {target !== null && target !== v.revision && (
              <span> · {t('plans.latest', { n: target })}</span>
            )}
          </span>
          <span className="dot" aria-hidden="true">
            ·
          </span>
          <span className="meta">
            {t('projects.created')} {formatDate(v.createdAt)}
          </span>
          <span className="dot" aria-hidden="true">
            ·
          </span>
          <ProgressMeter
            done={v.tasks.filter((x) => x.status === 'done').length}
            total={v.tasks.length}
          />
        </div>
      </header>

      {(v.stale || behind) && target !== null && (
        <div className="alert warn stale-banner" role="note">
          <p>
            <strong>{t('plan.staleTitle', { n: v.revision, m: target })}</strong>
          </p>
          {behind && (
            <p>
              {t('plan.changedKeys')}:{' '}
              {diff.isPending ? (
                t('common.loading')
              ) : changed.length ? (
                <span className="chips">
                  {changed.map((k) => {
                    const gone = removedKeys.has(k);
                    return (
                      <RefChip
                        key={k}
                        project={key}
                        refKey={k}
                        spec={v.spec}
                        title={gone ? null : (latestTexts.get(k) ?? null)}
                        state={gone ? 'removed' : null}
                        revision={target}
                      />
                    );
                  })}
                </span>
              ) : (
                t('trace.none')
              )}{' '}
              <Link to={`${specPath(key, v.spec)}/diff?from=${v.revision}&to=${target}`}>
                {t('plan.showDiff')}
              </Link>
            </p>
          )}
          {staleTasks.length > 0 && (
            <p>
              {t('plan.staleTasks')}:{' '}
              <TaskChips
                project={key}
                keys={staleTasks}
                tasks={new Map(v.tasks.map((x) => [x.key, x] as const))}
              />
            </p>
          )}
          {writer && (
            <div className="actions">
              {staleTasks.length === 0 ? (
                <button
                  type="button"
                  disabled={rebase.isPending}
                  onClick={() => rebase.mutate(false)}
                >
                  {t('plan.rebase', { n: target })}
                </button>
              ) : isMaintainerRole(role) ? (
                <button
                  type="button"
                  className="danger"
                  disabled={rebase.isPending}
                  onClick={() =>
                    window.confirm(t('plan.confirmForce', { n: staleTasks.length })) &&
                    rebase.mutate(true)
                  }
                >
                  {t('plan.rebaseForce', { n: target })}
                </button>
              ) : (
                <>
                  <button type="button" disabled>
                    {t('plan.rebase', { n: target })}
                  </button>
                  <span className="muted small">{t('plan.rebaseBlocked')}</span>
                </>
              )}
            </div>
          )}
          <ConflictOrError
            error={rebase.error}
            message={t('conflict.plan')}
            onReload={() => {
              rebase.reset();
              void query.refetch();
            }}
          />
        </div>
      )}

      <div className="toolbar" role="toolbar" aria-label={t('common.actions')}>
        {writer && !editing && (
          <button type="button" onClick={() => setEditing(true)}>
            {t('plan.edit')} <kbd>e</kbd>
          </button>
        )}
        <Link className="button" to={historyPath(key, 'plan', planObjectId(key, v.key))}>
          {t('history.title')}
        </Link>
      </div>

      {editing ? (
        <EditPlan
          key={v.version}
          project={key}
          v={v}
          onDone={() => setEditing(false)}
          onSaved={adopt}
          onReload={() => void query.refetch()}
        />
      ) : (
        <section className="spec-section">
          <h2>{t('plan.approach')}</h2>
          <Markdown source={v.approach} />
        </section>
      )}

      <section className="spec-section" aria-labelledby="plan-tasks">
        <div className="section-head">
          <h2 id="plan-tasks">{t('plan.tasks')}</h2>
          <div className="seg" role="group" aria-label={t('plan.layout')}>
            <button
              type="button"
              className="ghost small"
              aria-pressed={layout === 'columns'}
              onClick={() => setLayout('columns')}
            >
              {t('plan.layoutColumns')}
            </button>
            <button
              type="button"
              className="ghost small"
              aria-pressed={layout === 'list'}
              onClick={() => setLayout('list')}
            >
              {t('plan.layoutList')}
            </button>
          </div>
          {writer && !creating && (
            <button type="button" className="small" onClick={() => setCreating(true)}>
              {t('plan.newTask')} <kbd>n</kbd>
            </button>
          )}
          <span className="muted small">{t('plan.boardHelp')}</span>
        </div>
        {created && (
          <p className="ok" role="status">
            {t('plan.taskCreated')} <Link to={taskPath(key, created)}>{created}</Link>
          </p>
        )}
        {creating && (
          <Suspense fallback={<Loading />}>
            <TaskForm
              heading={t('plan.newTask')}
              initial={emptyTask()}
              requirements={content.data?.content.requirements}
              candidates={v.tasks}
              submitLabel={t('common.create')}
              busy={createTask.isPending}
              status={
                <>
                  <ErrorBox error={content.error} />
                  <ErrorBox error={createTask.error} />
                </>
              }
              onSubmit={(x) => createTask.mutate(x)}
              onCancel={() => {
                createTask.reset();
                setCreating(false);
              }}
            />
          </Suspense>
        )}
        {v.tasks.length === 0 ? (
          <p className="muted">{t('plan.noTasks')}</p>
        ) : (
          <TaskBoard
            project={key}
            tasks={v.tasks}
            layout={layout}
            spec={v.spec}
            removed={removedKeys}
            revision={target}
          />
        )}
      </section>
    </section>
  );
}

function EditPlan({
  project,
  v,
  onDone,
  onSaved,
  onReload,
}: {
  project: string;
  v: PlanView;
  onDone: () => void;
  onSaved: (p: PlanView) => Promise<void>;
  onReload: () => void;
}) {
  const [title, setTitle] = useState(v.title);
  const [approach, setApproach] = useState(v.approach);
  const save = useMutation({
    mutationFn: () => api.updatePlan(project, v.key, { title: title.trim(), approach }, v.version),
    onSuccess: async (p) => {
      await onSaved(p);
      onDone();
    },
  });
  const dirty = title !== v.title || approach !== v.approach;
  return (
    <form
      className="card form wide"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) save.mutate();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (!dirty || window.confirm(t('decision.confirmDiscard'))))
          onDone();
        if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          if (title.trim()) save.mutate();
        }
      }}
    >
      <h2>{t('plan.editTitle', { key: v.key })}</h2>
      <label>
        {t('plan.title')}
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          maxLength={300}
          autoFocus
        />
      </label>
      <Suspense fallback={<Loading />}>
        <MarkdownField
          label={t('plan.approach')}
          value={approach}
          onChange={setApproach}
          minLines={8}
        />
      </Suspense>
      <ConflictOrError
        error={save.error}
        message={t('conflict.planEdit')}
        reloadLabel={t('conflict.reloadDiscard')}
        onReload={() => {
          save.reset();
          onReload();
        }}
      />
      <div className="actions">
        <button type="submit" className="primary" disabled={save.isPending || !title.trim()}>
          {t('common.save')}
        </button>
        <button
          type="button"
          onClick={() => (!dirty || window.confirm(t('decision.confirmDiscard'))) && onDone()}
        >
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
