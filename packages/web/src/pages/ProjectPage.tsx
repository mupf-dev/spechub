import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import {
  ROLES,
  type ApprovalMode,
  type ChatDecisionsMode,
  type ProjectRole,
  type ProjectView,
} from '../api/types';
import { ErrorBox, Loading, roleLabel, StatusBadge } from '../components/common';
import { Crumbs, PageTitle } from '../components/page';
import { useShortcuts } from '../components/shortcuts';
import { WorkingAgreementPanel } from '../components/WorkingAgreement';
import { t } from '../i18n';
import { useProjectAdmin } from '../lib/project-admin';
import { chatModeOf, delegationAllowed, effectiveChatMode } from '../lib/chat';
import { deviationSettings } from '../lib/compliance';
import { reviewerCandidates, staleReviewers, toggleReviewer } from '../lib/working-agreement';
import type { DeviationApproval } from '../api/compliance-types';
import { ComplianceTab } from './compliance/ComplianceTab';
import { DecisionsTab } from './DecisionsTab';
import { PlansTab } from './PlansTab';
import { ProjectOverview } from './ProjectOverview';
import { ProjectAgentsTab } from './ProjectAgentsTab';
import { ProjectWebhooksTab } from './ProjectWebhooksTab';

type Tab =
  | 'specs'
  | 'plans'
  | 'decisions'
  | 'compliance'
  | 'agreement'
  | 'members'
  | 'agents'
  | 'settings'
  | 'webhooks';
const TABS: Tab[] = [
  'specs',
  'plans',
  'decisions',
  'compliance',
  'agreement',
  'members',
  'agents',
  'settings',
  'webhooks',
];
const DEVIATION_APPROVALS: DeviationApproval[] = ['maintainer', 'compliance_manager', 'both'];

const canWrite = (r: ProjectRole | null) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';
const isMaintainer = (r: ProjectRole | null) => r === 'admin' || r === 'maintainer';

export function ProjectPage() {
  const { key = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'specs';
  const project = useQuery({ queryKey: ['project', key], queryFn: () => api.project(key) });
  const selectTab = (next: Tab) =>
    setParams(next === 'specs' ? {} : { tab: next }, { replace: true });

  useShortcuts(
    [
      { keys: 'g s', label: 'shortcuts.tabSpecs', run: () => selectTab('specs') },
      { keys: 'g l', label: 'shortcuts.tabPlans', run: () => selectTab('plans') },
      { keys: 'g d', label: 'shortcuts.tabDecisions', run: () => selectTab('decisions') },
      { keys: 'g c', label: 'shortcuts.tabCompliance', run: () => selectTab('compliance') },
      { keys: 'g v', label: 'shortcuts.tabAgreement', run: () => selectTab('agreement') },
      { keys: 'g m', label: 'shortcuts.tabMembers', run: () => selectTab('members') },
      { keys: 'g a', label: 'shortcuts.tabAgents', run: () => selectTab('agents') },
      { keys: 'g e', label: 'shortcuts.tabSettings', run: () => selectTab('settings') },
      { keys: 'g w', label: 'shortcuts.tabWebhooks', run: () => selectTab('webhooks') },
    ],
    [key],
  );

  if (project.isPending) return <Loading />;
  if (project.error)
    return <ErrorBox error={project.error} onRetry={() => void project.refetch()} />;
  const p = project.data;

  return (
    <section className="detail-page project-page">
      <header className="page-head-c">
        <Crumbs items={[{ label: t('nav.projects'), to: '/projects' }, { label: p.key }]} />
        <PageTitle objKey={p.key}>{p.name}</PageTitle>
        <div className="meta-row">
          <span className="meta">
            {t('projects.myRole')} <b>{p.myRole ? roleLabel(p.myRole) : '–'}</b>
          </span>
          {isMaintainer(p.myRole) && (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <Link to={`/projects/${encodeURIComponent(p.key)}/audit`}>{t('audit.link')}</Link>
            </>
          )}
        </div>
        {p.description && <p className="lead">{p.description}</p>}
      </header>
      <ProjectOverview project={p.key} />
      <div className="project-tabs">
        <div role="tablist" className="tabs" aria-label={t('project.tabs')}>
          {TABS.map((tb) => (
            <button
              key={tb}
              role="tab"
              type="button"
              id={`tab-${tb}`}
              aria-selected={tab === tb}
              aria-controls={`panel-${tb}`}
              tabIndex={tab === tb ? 0 : -1}
              onClick={() => selectTab(tb)}
              onKeyDown={(e) => {
                const i = TABS.indexOf(tab);
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  const next =
                    TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!;
                  selectTab(next);
                  document.getElementById(`tab-${next}`)?.focus();
                }
              }}
            >
              {t(`project.tab.${tb}` as const)}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === 'specs' && <SpecsTab project={p} />}
          {tab === 'plans' && <PlansTab project={p} />}
          {tab === 'decisions' && <DecisionsTab project={p} />}
          {tab === 'compliance' && <ComplianceTab project={p} />}
          {tab === 'agreement' && <WorkingAgreementPanel project={p.key} />}
          {tab === 'members' && <MembersTab project={p} />}
          {tab === 'agents' && <ProjectAgentsTab project={p} />}
          {tab === 'settings' && <SettingsTab project={p} />}
          {tab === 'webhooks' && <ProjectWebhooksTab project={p} />}
        </div>
      </div>
    </section>
  );
}

function SpecsTab({ project }: { project: ProjectView }) {
  const key = project.key;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // „Neu → Spec“ in the top bar links here with ?create=1.
  const [params, setParams] = useSearchParams();
  const createParam = params.get('create') === '1';
  useEffect(() => {
    if (!createParam) return;
    if (canWrite(project.myRole)) setCreating(true);
    setParams({}, { replace: true });
  }, [createParam, project.myRole, setParams]);
  const specs = useQuery({
    queryKey: ['specs', key, archived],
    queryFn: () => api.specs(key, archived),
  });
  const importMd = useMutation({
    mutationFn: async (file: File) => api.importSpec(key, await file.text()),
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: ['specs', key] });
      navigate(`/projects/${encodeURIComponent(key)}/specs/${encodeURIComponent(s.key)}`);
    },
  });

  useShortcuts(
    canWrite(project.myRole)
      ? [{ keys: 'n', label: 'shortcuts.newSpec', run: () => setCreating(true) }]
      : [],
    [project.myRole],
  );

  return (
    <div>
      <div className="toolbar">
        {canWrite(project.myRole) && (
          <button type="button" onClick={() => setCreating((c) => !c)} aria-expanded={creating}>
            {t('specs.new')}
          </button>
        )}
        {isMaintainer(project.myRole) && (
          <>
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={importMd.isPending}
            >
              {t('specs.import')}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".md,text/markdown,text/plain"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) importMd.mutate(f);
                e.target.value = '';
              }}
            />
          </>
        )}
        <label className="inline">
          <input
            type="checkbox"
            checked={archived}
            onChange={(e) => setArchived(e.target.checked)}
          />
          {t('specs.showArchived')}
        </label>
      </div>
      <ErrorBox error={importMd.error} />
      {creating && <CreateSpec projectKey={key} onDone={() => setCreating(false)} />}
      {specs.isPending && <Loading />}
      <ErrorBox error={specs.error} onRetry={() => void specs.refetch()} />
      {specs.data &&
        (specs.data.items.length === 0 ? (
          <p className="muted">{t('specs.none')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('spec.key')}</th>
                <th>{t('spec.title')}</th>
                <th>{t('spec.owner')}</th>
                <th>{t('spec.tags')}</th>
                <th>{t('specs.approved')}</th>
                <th>{t('specs.latest')}</th>
                <th>{t('specs.openDrafts')}</th>
              </tr>
            </thead>
            <tbody>
              {specs.data.items.map((s) => (
                <tr key={s.key} className={s.archived ? 'archived' : undefined}>
                  <td>
                    <Link
                      to={`/projects/${encodeURIComponent(key)}/specs/${encodeURIComponent(s.key)}`}
                    >
                      <code>{s.key}</code>
                    </Link>
                  </td>
                  <td>
                    <Link
                      to={`/projects/${encodeURIComponent(key)}/specs/${encodeURIComponent(s.key)}`}
                    >
                      {s.title}
                    </Link>
                    {s.archived && <span className="badge archived">{t('spec.archived')}</span>}
                  </td>
                  <td>{s.owner || '–'}</td>
                  <td>
                    {s.tags.map((tag) => (
                      <span key={tag} className="tag">
                        {tag}
                      </span>
                    ))}
                  </td>
                  <td>
                    {s.latestApprovedRevision !== null ? `r${s.latestApprovedRevision}` : '–'}
                  </td>
                  <td>
                    r{s.latestRevision} <StatusBadge status={s.latestStatus} />
                  </td>
                  <td>{s.openDrafts || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
    </div>
  );
}

function CreateSpec({ projectKey, onDone }: { projectKey: string; onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState('');
  const [tags, setTags] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api.createSpec(projectKey, {
        title: title.trim(),
        ...(owner.trim() ? { owner: owner.trim() } : {}),
        tags: tags
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: ['specs', projectKey] });
      onDone();
      navigate(
        `/projects/${encodeURIComponent(projectKey)}/specs/${encodeURIComponent(s.key)}/revisions/${s.revision.number}/edit`,
      );
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form className="card form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone()}>
      <h2>{t('specs.new')}</h2>
      <label>
        {t('spec.title')}
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          maxLength={300}
          autoFocus
        />
      </label>
      <label>
        {t('spec.owner')}
        <input value={owner} onChange={(e) => setOwner(e.target.value)} maxLength={200} />
      </label>
      <label>
        {t('spec.tags')}
        <input
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder={t('specs.tagsHint')}
        />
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

function MembersTab({ project }: { project: ProjectView }) {
  const key = project.key;
  const qc = useQueryClient();
  const admin = useProjectAdmin(project);
  const members = useQuery({ queryKey: ['members', key], queryFn: () => api.members(key) });
  const users = useQuery({ queryKey: ['users'], queryFn: api.users, enabled: admin });
  const [newUser, setNewUser] = useState('');
  const [newRole, setNewRole] = useState<ProjectRole>('contributor');
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['members', key] }),
      qc.invalidateQueries({ queryKey: ['project', key] }),
    ]);
  const setRole = useMutation({
    mutationFn: (v: { userId: string; role: ProjectRole | null }) =>
      v.role ? api.setMember(key, v.userId, v.role) : api.removeMember(key, v.userId),
    onSuccess: refresh,
  });

  if (members.isPending) return <Loading />;
  if (members.error)
    return <ErrorBox error={members.error} onRetry={() => void members.refetch()} />;
  const memberIds = new Set(members.data.items.map((m) => m.userId));
  const candidates = (users.data?.items ?? []).filter((u) => !memberIds.has(u.id));

  return (
    <div>
      <ErrorBox error={setRole.error} />
      <table className="table">
        <thead>
          <tr>
            <th>{t('members.name')}</th>
            <th>{t('members.email')}</th>
            <th>{t('members.role')}</th>
            {admin && <th>{t('common.actions')}</th>}
          </tr>
        </thead>
        <tbody>
          {members.data.items.map((m) => (
            <tr key={m.userId}>
              <td>{m.displayName}</td>
              <td>{m.email ?? '–'}</td>
              <td>
                {admin ? (
                  <select
                    value={m.role}
                    aria-label={t('members.roleFor', { name: m.displayName })}
                    disabled={setRole.isPending}
                    onChange={(e) =>
                      setRole.mutate({ userId: m.userId, role: e.target.value as ProjectRole })
                    }
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {roleLabel(r)}
                      </option>
                    ))}
                  </select>
                ) : (
                  roleLabel(m.role)
                )}
              </td>
              {admin && (
                <td>
                  <button
                    type="button"
                    className="danger"
                    disabled={setRole.isPending}
                    onClick={() => {
                      if (window.confirm(t('members.confirmRemove', { name: m.displayName })))
                        setRole.mutate({ userId: m.userId, role: null });
                    }}
                  >
                    {t('members.remove')}
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {admin && (
        <form
          className="toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            if (newUser)
              setRole.mutate(
                { userId: newUser, role: newRole },
                { onSuccess: () => setNewUser('') },
              );
          }}
        >
          <label className="inline">
            {t('members.add')}
            <select value={newUser} onChange={(e) => setNewUser(e.target.value)} required>
              <option value="">{t('members.pickUser')}</option>
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName}
                  {u.email ? ` <${u.email}>` : ''}
                </option>
              ))}
            </select>
          </label>
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as ProjectRole)}
            aria-label={t('members.role')}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
          <button type="submit" disabled={!newUser || setRole.isPending}>
            {t('members.addButton')}
          </button>
          <ErrorBox error={users.error} />
        </form>
      )}
    </div>
  );
}

function SettingsTab({ project }: { project: ProjectView }) {
  const qc = useQueryClient();
  const admin = useProjectAdmin(project);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [required, setRequired] = useState(project.requiredApprovals);
  const [authorMay, setAuthorMay] = useState(project.authorMayApprove);
  const [mode, setMode] = useState<ApprovalMode>(project.approvalMode);
  const [chat, setChat] = useState<ChatDecisionsMode>(chatModeOf(project));
  const chatToSave = effectiveChatMode(chat, mode);
  const [devApproval, setDevApproval] = useState<DeviationApproval>(
    deviationSettings(project).approval,
  );
  const [reminderDays, setReminderDays] = useState(deviationSettings(project).reminderDays);
  const [reviewers, setReviewers] = useState<string[]>(project.defaultReviewers ?? []);
  const members = useQuery({
    queryKey: ['members', project.key],
    queryFn: () => api.members(project.key),
    enabled: project.defaultReviewers !== undefined,
  });
  const staleIds = members.data ? staleReviewers(reviewers, members.data.items) : [];
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api.updateProject(
        project.key,
        {
          name: name.trim(),
          description,
          requiredApprovals: required,
          authorMayApprove: authorMay,
          approvalMode: mode,
          chatDecisions: chatToSave,
          // Phase 7 settings only when the server knows them (older servers reject them).
          ...(project.deviationApproval !== undefined && {
            deviationApproval: devApproval,
            deviationReminderDays: reminderDays,
          }),
          ...(project.defaultReviewers !== undefined && { defaultReviewers: reviewers }),
        },
        project.version,
      ),
    onSuccess: (p) => {
      qc.setQueryData(['project', project.key], p);
      void qc.invalidateQueries({ queryKey: ['projects'] });
      setSaved(true);
    },
  });
  const stale = save.error instanceof ApiError && save.error.status === 412;
  const reload = async () => {
    const fresh = await qc.fetchQuery({
      queryKey: ['project', project.key],
      queryFn: () => api.project(project.key),
    });
    setName(fresh.name);
    setDescription(fresh.description);
    setRequired(fresh.requiredApprovals);
    setAuthorMay(fresh.authorMayApprove);
    setMode(fresh.approvalMode);
    setChat(chatModeOf(fresh));
    setDevApproval(deviationSettings(fresh).approval);
    setReminderDays(deviationSettings(fresh).reminderDays);
    setReviewers(fresh.defaultReviewers ?? []);
    save.reset();
  };

  return (
    <form
      className="form narrow"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        save.mutate();
      }}
    >
      <fieldset disabled={!admin}>
        {!admin && <p className="muted">{t('settings.adminOnly')}</p>}
        <label>
          {t('projects.name')}
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </label>
        <label>
          {t('projects.description')}
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
        </label>
        <label>
          {t('settings.requiredApprovals')}
          <input
            type="number"
            min={1}
            max={10}
            value={required}
            onChange={(e) => setRequired(Number(e.target.value))}
            required
          />
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={authorMay}
            onChange={(e) => setAuthorMay(e.target.checked)}
          />
          {t('settings.authorMayApprove')}
        </label>
        <fieldset className="approval-mode">
          <legend>{t('settings.approvalMode')}</legend>
          {(['team', 'solo'] as const).map((m) => (
            <label key={m} className="inline">
              <input
                type="radio"
                name="approvalMode"
                value={m}
                checked={mode === m}
                onChange={() => setMode(m)}
              />
              {t(m === 'team' ? 'settings.approvalMode.team' : 'settings.approvalMode.solo')}
            </label>
          ))}
          <p className="muted small">
            {t(
              mode === 'solo' ? 'settings.approvalMode.soloHelp' : 'settings.approvalMode.teamHelp',
            )}
          </p>
        </fieldset>
        <fieldset className="chat-decisions-mode">
          <legend>{t('settings.chatDecisions')}</legend>
          {(['off', 'confirm', 'delegation'] as const).map((m) => {
            const disabled = m === 'delegation' && !delegationAllowed(mode);
            return (
              <label key={m} className="inline">
                <input
                  type="radio"
                  name="chatDecisions"
                  value={m}
                  checked={chatToSave === m}
                  disabled={disabled}
                  aria-describedby={disabled ? 'chat-delegation-solo' : undefined}
                  onChange={() => setChat(m)}
                />
                {t(`settings.chatDecisions.${m}` as const)}
              </label>
            );
          })}
          <p className="muted small">{t(`settings.chatDecisions.${chatToSave}Help` as const)}</p>
          {chatModeOf(project) === 'delegation' && (
            <p className="small">
              <Link to="/mandates">{t('mandates.link')}</Link>
            </p>
          )}
          {!delegationAllowed(mode) && (
            <p className="muted small" id="chat-delegation-solo">
              {chat === 'delegation'
                ? t('settings.chatDecisions.downgraded')
                : t('settings.chatDecisions.delegationSoloOnly')}
            </p>
          )}
        </fieldset>
        {project.defaultReviewers !== undefined && (
          <fieldset className="default-reviewers">
            <legend>{t('settings.defaultReviewers')}</legend>
            <p className="muted small">{t('settings.defaultReviewersHelp')}</p>
            <ErrorBox error={members.error} />
            {members.data &&
              (reviewerCandidates(members.data.items).length === 0 ? (
                <p className="muted small">{t('settings.defaultReviewersNone')}</p>
              ) : (
                reviewerCandidates(members.data.items).map((m) => (
                  <label key={m.userId} className="inline">
                    <input
                      type="checkbox"
                      checked={reviewers.includes(m.userId)}
                      onChange={(e) =>
                        setReviewers(toggleReviewer(reviewers, m.userId, e.target.checked))
                      }
                    />
                    {m.displayName} ({roleLabel(m.role)})
                  </label>
                ))
              ))}
            {staleIds.length > 0 && (
              <p className="muted small">
                {t('settings.defaultReviewersStale', { n: staleIds.length })}{' '}
                <button
                  type="button"
                  className="ghost small"
                  onClick={() => setReviewers(reviewers.filter((id) => !staleIds.includes(id)))}
                >
                  {t('settings.defaultReviewersPrune')}
                </button>
              </p>
            )}
          </fieldset>
        )}
        {project.deviationApproval !== undefined && (
          <fieldset className="deviation-settings">
            <legend>{t('compliance.settings.title')}</legend>
            <p className="muted small">{t('compliance.settings.intro')}</p>
            {DEVIATION_APPROVALS.map((m) => (
              <label key={m} className="inline">
                <input
                  type="radio"
                  name="deviationApproval"
                  value={m}
                  checked={devApproval === m}
                  onChange={() => setDevApproval(m)}
                />
                {t(`compliance.settings.approval.${m}` as const)}
              </label>
            ))}
            <p className="muted small">
              {t(`compliance.dev.approvalNote.${devApproval}` as const)}{' '}
              {mode === 'solo' && t('compliance.dev.soloNote')}
            </p>
            <label>
              {t('compliance.settings.reminderDays')}
              <input
                type="number"
                min={1}
                max={180}
                value={reminderDays}
                onChange={(e) => setReminderDays(Number(e.target.value))}
                required
                aria-describedby="reminder-help"
              />
              <span className="muted small" id="reminder-help">
                {t('compliance.settings.reminderHelp')}
              </span>
            </label>
          </fieldset>
        )}
        {stale ? (
          <div className="alert warn" role="alert">
            <p>{t('conflict.project')}</p>
            <button type="button" onClick={() => void reload()}>
              {t('conflict.reload')}
            </button>
          </div>
        ) : (
          <ErrorBox error={save.error} />
        )}
        {saved && (
          <p className="ok" role="status">
            {t('common.saved')}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
