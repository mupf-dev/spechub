import { lazy, Suspense, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import {
  EVIDENCE_TYPES,
  type AgentView,
  type EvidenceType,
  type MemberView,
  type DecisionSummary,
  type TaskTraceView,
  type TaskUpdate,
  type TaskView,
} from '../api/types';
import { ConflictOrError, ErrorBox, Loading, Markdown, priorityLabel } from '../components/common';
import { ContextBundleActions } from '../components/ContextBundle';
import { Crumbs, PageTitle } from '../components/page';
import { agentsInProject } from '../lib/agents';
import { agentsQuery } from './AgentsPage';
import { DecisionGroupsView, projectWideQuery } from '../components/LinksPanel';
import { RefChip, TaskChips } from '../components/refs';
import { useShortcuts } from '../components/shortcuts';
import {
  AssigneeText,
  EvidenceTypeTag,
  StaleBadge,
  StaleChangesView,
  TaskStatusBadge,
  taskStatusLabel,
} from '../components/tasks';
import type { TaskFormValue } from '../components/TaskForm';
import { formatDate, t } from '../i18n';
import { historyPath } from '../lib/audit';
import { specPath } from '../lib/decision';
import { applicableKeys, decisionGroups } from '../lib/links';
import { isContributor, isMaintainerRole } from '../lib/review';
import {
  assigneeValue,
  dependencyCandidates,
  dependencyRows,
  openDependencies,
  parseAssigneeValue,
  planPath,
  plansTabPath,
  statusOptions,
  taskObjectId,
} from '../lib/tasks';
import { ExternalRefs } from './spec/ExternalRefs';
import { QuestionsPanel } from './spec/QuestionsPanel';

const MarkdownField = lazy(() => import('../components/MarkdownField'));
const TaskForm = lazy(() => import('../components/TaskForm'));

/**
 * Task page (REQ-1.10/1.11): fields, status with dependency and evidence rules, assignee,
 * notes, evidence, stale diff + rebase, linked requirements/criteria with decisions, questions,
 * external references, history.
 */
export function TaskPage() {
  const { key = '', task = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const project = useQuery({ queryKey: ['project', key], queryFn: () => api.project(key) });
  const query = useQuery({ queryKey: ['task', key, task], queryFn: () => api.task(key, task) });
  const x = query.data;
  const plan = useQuery({
    queryKey: ['plan', key, x?.plan],
    queryFn: () => api.plan(key, x!.plan),
    enabled: !!x,
  });
  const trace = useQuery({
    queryKey: ['taskTrace', key, task, x?.version],
    queryFn: () => api.taskTrace(key, task),
    enabled: !!x,
  });
  const members = useQuery({ queryKey: ['members', key], queryFn: () => api.members(key) });
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  const role = project.data?.myRole;
  const writer = isContributor(role);
  // Agents with `propose` scope may work on tasks; the list may be closed to non-admins.
  const agents = useQuery({ ...agentsQuery, enabled: writer, retry: false });
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [formGen, setFormGen] = useState(0);
  const [editingNotes, setEditingNotes] = useState(false);
  const [linksOpen, setLinksOpen] = useState(true);
  const projectWide = useQuery(projectWideQuery(key));

  const content = useQuery({
    queryKey: ['spec', key, x?.spec, x?.revision],
    queryFn: () => api.revision(key, x!.spec, x!.revision),
    enabled: !!x && editing,
  });

  const adopt = async (v: TaskView | undefined) => {
    if (v) qc.setQueryData(['task', key, task], v);
    await Promise.all([
      v ? Promise.resolve() : qc.invalidateQueries({ queryKey: ['task', key, task] }),
      qc.invalidateQueries({ queryKey: ['plan', key] }),
      qc.invalidateQueries({ queryKey: ['plans', key] }),
      qc.invalidateQueries({ queryKey: ['coverage', key] }),
      qc.invalidateQueries({ queryKey: ['reqTrace', key] }),
    ]);
  };

  const update = useMutation({
    mutationFn: (input: TaskUpdate) => api.updateTask(key, task, input, x!.version),
    onSuccess: adopt,
  });
  const save = useMutation({
    mutationFn: (v: TaskFormValue) => api.updateTask(key, task, v, x!.version),
    onSuccess: async (v) => {
      setEditing(false);
      setDirty(false);
      await adopt(v);
    },
  });
  const rebase = useMutation({
    mutationFn: () => api.rebaseTask(key, task, x!.version),
    onSuccess: adopt,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTask(key, task, x!.version),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ['task', key, task] });
      await adopt(undefined).catch(() => undefined);
      navigate(planPath(key, x!.plan));
    },
  });

  useShortcuts(
    writer && !editing
      ? [{ keys: 'e', label: 'shortcuts.editTask', run: () => setEditing(true) }]
      : [],
    [writer, editing],
  );
  useShortcuts(
    [
      {
        keys: 'l',
        label: 'shortcuts.links',
        run: () => {
          setLinksOpen((o) => !o);
          document.getElementById('task-links')?.scrollIntoView({ block: 'nearest' });
        },
      },
    ],
    [],
  );

  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorBox error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  const planTasks = plan.data?.tasks ?? [];
  const planTaskMap = new Map(planTasks.map((x) => [x.key, x] as const));
  const deps = dependencyRows(v.dependsOn, planTasks);
  const openDeps = plan.data ? openDependencies(deps) : [];
  const options = statusOptions(
    { status: v.status, evidenceCount: v.evidence.length },
    openDeps,
    role,
  );
  const target = plan.data?.latestApprovedRevision ?? null;
  const reload = async () => {
    update.reset();
    rebase.reset();
    remove.reset();
    await query.refetch();
  };
  const canDelete = isMaintainerRole(role) && v.status === 'todo' && v.evidence.length === 0;
  const busy = update.isPending || rebase.isPending || remove.isPending;

  return (
    <section className="detail-page">
      <header className="page-head-c">
        <Crumbs
          items={[
            { label: t('nav.projects'), to: '/projects' },
            { label: key, to: `/projects/${encodeURIComponent(key)}` },
            { label: t('project.tab.plans'), to: plansTabPath(key) },
            { label: v.plan, to: planPath(key, v.plan) },
            { label: v.key },
          ]}
        />
        <PageTitle objKey={v.key}>{v.title}</PageTitle>
        <div className="meta-row">
          <TaskStatusBadge status={v.status} />
          {v.stale && <StaleBadge since={v.staleSince} />}
          <span className="meta">
            {t('task.assignee')} <AssigneeText assignee={v.assignee} />
          </span>
        </div>
      </header>
      <dl className="meta facts">
        <dt>{t('task.plan')}</dt>
        <dd>
          <RefChip project={key} refKey={v.plan} kind="plan" title={plan.data?.title} />
        </dd>
        <dt>{t('plan.spec')}</dt>
        <dd>
          <RefChip project={key} refKey={v.spec} kind="spec" peek={false} className="ref-plain" />{' '}
          <Link to={`${specPath(key, v.spec)}?revision=${v.revision}`}>r{v.revision}</Link>
          {trace.data?.revision !== undefined && trace.data.revision !== v.revision && (
            <span className="muted">
              {' '}
              ·{' '}
              <Link to={`${specPath(key, v.spec)}?revision=${trace.data.revision}`}>
                {t('task.textsFrom', { n: trace.data.revision })}
              </Link>
            </span>
          )}
        </dd>
        <dt>{t('task.assignee')}</dt>
        <dd>
          <AssigneeText assignee={v.assignee} />
        </dd>
        <dt>{t('projects.created')}</dt>
        <dd>{formatDate(v.createdAt)}</dd>
        <dt>{t('task.updated')}</dt>
        <dd>{formatDate(v.updatedAt)}</dd>
      </dl>

      {v.stale && (
        <div className="alert warn stale-banner" role="note">
          <p>
            <strong>{t('task.staleTitle', { n: v.revision })}</strong>
          </p>
          <StaleChangesView changes={v.staleChanges} />
          {writer && target !== null && (
            <div className="actions">
              <button type="button" disabled={busy} onClick={() => rebase.mutate()}>
                {t('task.rebase', { n: target })}
              </button>
              <span className="muted small">{t('task.rebaseHint')}</span>
            </div>
          )}
          <ConflictOrError
            error={rebase.error}
            message={t('conflict.task')}
            onReload={() => void reload()}
          />
        </div>
      )}

      <div className="toolbar" role="toolbar" aria-label={t('common.actions')}>
        {writer && !editing && (
          <button type="button" onClick={() => setEditing(true)}>
            {t('task.edit')} <kbd>e</kbd>
          </button>
        )}
        <ContextBundleActions project={key} target={{ task: v.key }} />
        <Link className="button ghost" to={historyPath(key, 'task', taskObjectId(key, v.key))}>
          {t('history.title')}
        </Link>
        {!linksOpen && (
          <button type="button" className="ghost" onClick={() => setLinksOpen(true)}>
            {t('spec.strip.open')} <kbd>l</kbd>
          </button>
        )}
        {canDelete && (
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() =>
              window.confirm(t('task.confirmDelete', { key: v.key })) && remove.mutate()
            }
          >
            {t('task.delete')}
          </button>
        )}
      </div>
      <ConflictOrError
        error={remove.error}
        message={t('conflict.task')}
        onReload={() => void reload()}
      />

      <div className={`spec-layout task-layout${linksOpen ? ' links-open' : ' links-closed'}`}>
        <div className="spec-main">
          <section className="spec-section" aria-labelledby="task-status">
            <h2 id="task-status">{t('task.status')}</h2>
            <div className="seg status-buttons" role="group" aria-labelledby="task-status">
              {options.map((o) => (
                <button
                  key={o.status}
                  type="button"
                  className={o.force ? 'danger' : undefined}
                  aria-pressed={o.block === 'current'}
                  disabled={!o.enabled || busy}
                  title={
                    o.block === 'dependencies'
                      ? t('task.gateDeps', { keys: o.deps.join(', ') })
                      : o.block === 'evidence'
                        ? t('task.gateEvidence')
                        : undefined
                  }
                  onClick={() => {
                    if (o.force && !window.confirm(t('task.confirmForceDone', { key: v.key })))
                      return;
                    update.mutate(
                      o.force ? { status: o.status, force: true } : { status: o.status },
                    );
                  }}
                >
                  {taskStatusLabel(o.status)}
                  {o.force && ` (${t('task.force')})`}
                </button>
              ))}
            </div>
            {openDeps.length > 0 && v.status !== 'in_progress' && (
              <p className="hint">
                {t('task.gateDeps', { keys: openDeps.join(', ') })} {t('task.gateDepsHint')}
              </p>
            )}
            {v.evidence.length === 0 && v.status !== 'done' && (
              <p className="hint">
                {t('task.gateEvidence')}{' '}
                {isMaintainerRole(role) ? t('task.gateEvidenceForce') : t('task.gateEvidenceHint')}
              </p>
            )}
            <ConflictOrError
              error={update.error}
              message={t('conflict.task')}
              onReload={() => void reload()}
            />

            <AssigneeRow
              v={v}
              members={members.data?.items ?? []}
              agents={agentsInProject(agents.data ?? [], key, true).filter(
                (a) => a.scope === 'propose',
              )}
              meId={me.data?.id}
              writer={writer}
              busy={busy}
              onChange={(assignee) => update.mutate({ assignee })}
            />
          </section>

          {editing ? (
            <Suspense fallback={<Loading />}>
              <TaskForm
                key={`${v.version}-${formGen}`}
                heading={t('task.editTitle', { key: v.key })}
                initial={{
                  title: v.title,
                  description: v.description,
                  requirements: v.requirements,
                  criteria: v.criteria,
                  dependsOn: v.dependsOn,
                }}
                requirements={content.data?.content.requirements}
                candidates={dependencyCandidates(planTasks, v.key)}
                submitLabel={t('common.save')}
                busy={save.isPending}
                onDirty={setDirty}
                status={
                  <>
                    <ErrorBox error={content.error} />
                    <ConflictOrError
                      error={save.error}
                      message={t('conflict.taskEdit')}
                      reloadLabel={t('conflict.reloadDiscard')}
                      onReload={() =>
                        void reload().then(() => {
                          save.reset();
                          setDirty(false);
                          setFormGen((g) => g + 1);
                        })
                      }
                    />
                  </>
                }
                onSubmit={(input) => save.mutate(input)}
                onCancel={() => {
                  if (dirty && !window.confirm(t('decision.confirmDiscard'))) return;
                  save.reset();
                  setDirty(false);
                  setEditing(false);
                }}
              />
            </Suspense>
          ) : (
            <section className="spec-section">
              <h2>{t('task.description')}</h2>
              <Markdown source={v.description} />
            </section>
          )}

          <section className="spec-section" aria-labelledby="task-deps">
            <h2 id="task-deps">{t('task.dependencies')}</h2>
            <div className="pc-cols">
              <div>
                <h4>{t('task.dependsOn')}</h4>
                {deps.length === 0 ? (
                  <p className="muted empty">{t('trace.none')}</p>
                ) : (
                  <ul className="plain">
                    {deps.map((d) => (
                      <li key={d.key}>
                        <TaskChips project={key} keys={[d.key]} tasks={planTaskMap} />
                        {!d.done && <span className="muted small"> · {t('task.depOpen')}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <h4>{t('task.dependents')}</h4>
                {v.dependents.length === 0 ? (
                  <p className="muted empty">{t('trace.none')}</p>
                ) : (
                  <TaskChips
                    project={key}
                    keys={dependencyRows(v.dependents, planTasks).map((d) => d.key)}
                    tasks={planTaskMap}
                  />
                )}
              </div>
            </div>
          </section>

          <section className="spec-section" aria-labelledby="task-notes">
            <div className="section-head">
              <h2 id="task-notes">{t('task.notes')}</h2>
              {writer && !editingNotes && (
                <button type="button" className="ghost" onClick={() => setEditingNotes(true)}>
                  {t('task.editNotes')}
                </button>
              )}
            </div>
            {editingNotes ? (
              <NotesEditor
                key={v.version}
                initial={v.notes}
                busy={update.isPending}
                onSave={(notes) =>
                  update.mutate({ notes }, { onSuccess: () => setEditingNotes(false) })
                }
                onCancel={() => setEditingNotes(false)}
              />
            ) : (
              <Markdown source={v.notes} />
            )}
          </section>

          <EvidenceSection project={key} v={v} writer={writer} onChanged={adopt} />

          <QuestionsPanel project={key} target={{ task: v.key }} role={role} />
          <ExternalRefs project={key} target={{ task: v.key }} role={role} />
        </div>
        {linksOpen && (
          <aside className="spec-side">
            <LinkedRequirements
              project={key}
              v={v}
              trace={trace.data}
              error={trace.error}
              pending={trace.isPending}
              projectWide={projectWide.data?.items}
              onClose={() => setLinksOpen(false)}
            />
          </aside>
        )}
      </div>
    </section>
  );
}

function AssigneeRow({
  v,
  members,
  agents,
  meId,
  writer,
  busy,
  onChange,
}: {
  v: TaskView;
  members: MemberView[];
  agents: AgentView[];
  meId: string | undefined;
  writer: boolean;
  busy: boolean;
  onChange: (a: ReturnType<typeof parseAssigneeValue>) => void;
}) {
  const current = assigneeValue(v.assignee);
  const humans = members.filter((m) => m.role !== 'reader');
  const isMine = v.assignee?.kind === 'human' && v.assignee.id === meId;
  if (!writer) return null;
  return (
    <div className="toolbar">
      <label className="inline">
        {t('task.assignee')}
        <select
          value={current}
          disabled={busy}
          onChange={(e) => onChange(parseAssigneeValue(e.target.value))}
        >
          <option value="">{t('task.unassigned')}</option>
          {v.assignee &&
            !humans.some((m) => `human:${m.userId}` === current) &&
            !agents.some((a) => `agent:${a.id}` === current) && (
              <option value={current}>
                {v.assignee.label}
                {v.assignee.kind === 'agent' ? ` (${t('actor.agent')})` : ''}
              </option>
            )}
          {humans.map((m) => (
            <option key={m.userId} value={`human:${m.userId}`}>
              {m.displayName}
            </option>
          ))}
          {agents.length > 0 && (
            <optgroup label={t('nav.agents')}>
              {agents.map((a) => (
                <option key={a.id} value={`agent:${a.id}`}>
                  {a.name} ({t('actor.agent')})
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {meId && !isMine && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onChange({ kind: 'human', userId: meId })}
        >
          {t('task.assignMe')}
        </button>
      )}
    </div>
  );
}

function NotesEditor({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  busy: boolean;
  onSave: (notes: string) => void;
  onCancel: () => void;
}) {
  const [notes, setNotes] = useState(initial);
  return (
    <form
      className="form wide"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(notes);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
        if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          onSave(notes);
        }
      }}
    >
      <Suspense fallback={<Loading />}>
        <MarkdownField label={t('task.notes')} value={notes} onChange={setNotes} minLines={5} />
      </Suspense>
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          {t('common.save')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/**
 * „Verknüpfungen von TASK-n“ (UX P1.2/P1.5/P1.6): linked requirements and criteria with texts
 * (removed ones struck through), and the decisions that apply – linked accepted with excerpt
 * plus accepted project-wide ones, exactly what the context bundle gives agents (REQ-1.21).
 */
function LinkedRequirements({
  project,
  v,
  trace,
  error,
  pending,
  projectWide,
  onClose,
}: {
  project: string;
  v: TaskView;
  trace: TaskTraceView | undefined;
  error: unknown;
  pending: boolean;
  projectWide: DecisionSummary[] | undefined;
  onClose: () => void;
}) {
  const reqs = trace?.requirements ?? [];
  const crits = [
    ...(trace?.criteria ?? []),
    ...reqs.flatMap((r) => (r.criteria ?? []).map((c) => ({ ...c, requirement: r.key }))),
  ];
  const reqText = new Map(reqs.map((r) => [r.key, r] as const));
  const critInfo = new Map<string, { text: string; removed?: boolean }>(
    crits.map((c) => [c.key, c] as const),
  );
  const latest = trace?.revision;
  const groups = decisionGroups(trace?.decisions ?? [], projectWide ?? []);
  return (
    <section className="links-panel card task-links" aria-labelledby="task-links">
      <div className="lp-top">
        <h2 id="task-links" tabIndex={-1} className="lp-title">
          <span className="sr-only">{t('links.panelTitle', { key: v.key })}</span>
          <span className="lp-eyebrow" aria-hidden="true">
            {t('links.eyebrow')}
          </span>
          <span className="lp-subject" aria-hidden="true">
            {v.key}
          </span>
        </h2>
        <span className="spacer" />
        <button
          type="button"
          className="ghost icon icon-btn"
          aria-label={t('common.close')}
          title={`${t('common.close')} (l)`}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="lp-body">
        <div className="lp-section">
          <h3>{t('task.links')}</h3>
          {pending && <Loading />}
          <ErrorBox error={error} />
          {v.requirements.length === 0 && v.criteria.length === 0 && (
            <p className="muted empty">{t('links.none')}</p>
          )}
          {v.requirements.map((k) => {
            const r = reqText.get(k);
            const removed = !!r?.removed;
            const ownCrits = v.criteria.filter((c) => c.startsWith(`AC-${k.slice(4)}.`));
            return (
              <div key={k} className={`requirement${removed ? ' is-removed' : ''}`}>
                <h3>
                  <RefChip
                    project={project}
                    refKey={k}
                    kind="req"
                    spec={v.spec}
                    state={removed ? 'removed' : null}
                    revision={latest}
                  />
                  {r?.priority && (
                    <span className={`badge prio-${r.priority}`}>{priorityLabel(r.priority)}</span>
                  )}
                  {removed && latest !== undefined && (
                    <span className="removed-label small">
                      {t('task.removedReq', { n: latest })}
                    </span>
                  )}
                </h3>
                {r ? (
                  <div className={removed ? 'muted' : undefined}>
                    <Markdown source={r.text} />
                  </div>
                ) : (
                  !pending && <p className="muted small">–</p>
                )}
                {ownCrits.length > 0 && (
                  <div className="criteria">
                    {ownCrits.map((c) => {
                      const info = critInfo.get(c);
                      return (
                        <div key={c} className="criterion">
                          <RefChip
                            project={project}
                            refKey={c}
                            kind="ac"
                            spec={v.spec}
                            state={info?.removed ? 'removed' : null}
                            revision={latest}
                          />
                          <Markdown source={info?.text ?? ''} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {/* Criteria whose requirement is not linked (should not happen: criteria imply it). */}
          {v.criteria
            .filter((c) => !v.requirements.some((k) => c.startsWith(`AC-${k.slice(4)}.`)))
            .map((c) => (
              <div key={c} className="criterion">
                <RefChip project={project} refKey={c} kind="ac" spec={v.spec} />
                <Markdown source={critInfo.get(c)?.text ?? ''} />
              </div>
            ))}
        </div>
        <div className="lp-section">
          <h3>{t('links.section.decisions')}</h3>
          <p className="muted small context-hint">
            {t('task.contextHint')} · {t('task.contextCount', { n: applicableKeys(groups).length })}{' '}
            · <kbd>k</kbd> {t('context.copy')}
          </p>
          <DecisionGroupsView project={project} groups={groups} />
        </div>
      </div>
    </section>
  );
}

function EvidenceSection({
  project,
  v,
  writer,
  onChanged,
}: {
  project: string;
  v: TaskView;
  writer: boolean;
  onChanged: (v: TaskView | undefined) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<EvidenceType>('pr');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api.addEvidence(project, v.key, {
        type,
        url: url.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
      }),
    onSuccess: async (x) => {
      setUrl('');
      setLabel('');
      setAdding(false);
      await onChanged(x);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeEvidence(project, v.key, id),
    onSuccess: (x) => onChanged(x && typeof x === 'object' && 'key' in x ? x : undefined),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };

  return (
    <section className="spec-section" aria-labelledby="task-evidence">
      <div className="section-head">
        <h2 id="task-evidence">
          {t('task.evidence')} <span className="muted">({v.evidence.length})</span>
        </h2>
        {writer && (
          <button
            type="button"
            className="ghost"
            aria-expanded={adding}
            onClick={() => setAdding((a) => !a)}
          >
            {t('evidence.add')}
          </button>
        )}
      </div>
      <ErrorBox error={remove.error} />
      {v.evidence.length === 0 ? (
        <p className="muted empty">{t('evidence.none')}</p>
      ) : (
        <table className="table compact">
          <thead>
            <tr>
              <th>{t('evidence.type')}</th>
              <th>{t('evidence.link')}</th>
              <th>{t('evidence.addedBy')}</th>
              {writer && <th>{t('common.actions')}</th>}
            </tr>
          </thead>
          <tbody>
            {v.evidence.map((ev) => (
              <tr key={ev.id}>
                <td className="nowrap">
                  <EvidenceTypeTag type={ev.type} />
                </td>
                <td className="clip">
                  {/^https?:\/\//i.test(ev.url) ? (
                    <a href={ev.url} target="_blank" rel="noopener noreferrer nofollow">
                      {ev.label || ev.url}
                    </a>
                  ) : (
                    ev.label || ev.url
                  )}
                  {ev.label && <div className="muted small clip">{ev.url}</div>}
                </td>
                <td className="nowrap small">
                  {ev.addedBy} · {formatDate(ev.addedAt)}
                </td>
                {writer && (
                  <td>
                    <button
                      type="button"
                      className="danger"
                      disabled={remove.isPending}
                      onClick={() =>
                        window.confirm(
                          t('evidence.confirmRemove', { label: ev.label || ev.url }),
                        ) && remove.mutate(ev.id)
                      }
                    >
                      {t('evidence.remove')}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {adding && (
        <form
          className="card form"
          onSubmit={submit}
          onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
        >
          <h3>{t('evidence.add')}</h3>
          <fieldset className="inline-group">
            <legend>{t('evidence.type')}</legend>
            {EVIDENCE_TYPES.map((ty) => (
              <label key={ty} className="inline">
                <input
                  type="radio"
                  name="evidence-type"
                  value={ty}
                  checked={type === ty}
                  onChange={() => setType(ty)}
                />
                <EvidenceTypeTag type={ty} />
              </label>
            ))}
          </fieldset>
          <label>
            {t('evidence.url')}
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              pattern="https?://.+"
              title={t('refs.urlHint')}
              required
              maxLength={2000}
              autoFocus
            />
          </label>
          <label>
            {t('evidence.label')}
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={300} />
          </label>
          <ErrorBox error={add.error} />
          <div className="actions">
            <button type="submit" className="primary" disabled={add.isPending || !url.trim()}>
              {t('evidence.addButton')}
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
