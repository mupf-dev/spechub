import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import type {
  Anchor,
  CoverageView,
  DecisionSummary,
  ProjectRole,
  RevisionSummary,
  SpecTrace,
  SpecView,
  TaskSummary,
  TextSection,
} from '../api/types';
import {
  AnchorThreads,
  CommentMarker,
  CommentsProvider,
  type CommentsState,
} from '../components/comments';
import {
  coverageLabel,
  ErrorBox,
  Loading,
  Markdown,
  priorityLabel,
  StatusBadge,
} from '../components/common';
import { ActorName } from '../components/audit';
import { ContextBundleActions } from '../components/ContextBundle';
import { MenuButton } from '../components/MenuButton';
import { Crumbs, PageTitle } from '../components/page';
import { CoverageDot, projectWideQuery, RequirementLinksPanel } from '../components/LinksPanel';
import { DecisionChips, RefChip, TaskChips } from '../components/refs';
import { useShortcuts } from '../components/shortcuts';
import { formatDate, t } from '../i18n';
import { anchorDomId, anchorKey, groupThreads, parseAnchorKey } from '../lib/anchors';
import { coverageSummary, coveredPercent } from '../lib/coverage';
import { historyPath, revisionObjectId, specObjectId } from '../lib/audit';
import { nextRequirement, orphanLinks, sidebarGroups, stripModel } from '../lib/links';
import { isSolo } from '../lib/review';
import { CoveragePanel } from './spec/CoveragePanel';
import { ExternalRefs } from './spec/ExternalRefs';
import { QuestionsPanel } from './spec/QuestionsPanel';
import { ReviewPanel } from './spec/ReviewPanel';
import { SpecSummary } from './spec/SpecSummary';
import { proposePath } from './spec/TracePanel';

/** True while the media query matches (drawer layout of the Verknüpfungen panel). */
function useMedia(query: string): boolean {
  const get = () => typeof window !== 'undefined' && window.matchMedia?.(query).matches === true;
  const [match, setMatch] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** Focuses the key button of a requirement (scrolls it into view). */
function focusRequirement(req: string) {
  const el = document.getElementById(req)?.querySelector<HTMLElement>('button.req-key');
  el?.focus();
  el?.closest('.requirement')?.scrollIntoView({ block: 'nearest' });
}

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
}

const canWrite = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';
const isMaintainer = (r: ProjectRole | null | undefined) => r === 'admin' || r === 'maintainer';

type Transition = 'submit' | 'withdraw' | 'approve' | 'reject';

export function SpecPage() {
  const { key = '', spec = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const revParam = params.get('revision');
  const rev = revParam && /^\d+$/.test(revParam) ? Number(revParam) : undefined;

  const project = useQuery({ queryKey: ['project', key], queryFn: () => api.project(key) });
  const view = useQuery({
    queryKey: ['spec', key, spec, rev ?? 'default'],
    queryFn: () => (rev !== undefined ? api.revision(key, spec, rev) : api.spec(key, spec)),
  });
  const revisions = useQuery({
    queryKey: ['revisions', key, spec],
    queryFn: () => api.revisions(key, spec),
  });
  const trace = useQuery({
    queryKey: ['specTrace', key, spec],
    queryFn: () => api.specTrace(key, spec),
  });
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  const latestApproved = view.data?.latestApprovedRevision ?? null;
  // Same cache key as the coverage tab (CoveragePanel) for the latest approved revision.
  const coverage = useQuery({
    queryKey: ['coverage', key, spec, latestApproved ?? 'default'],
    queryFn: () => api.coverage(key, spec, latestApproved ?? undefined),
    enabled: latestApproved !== null,
  });
  const specTasks = useQuery({
    queryKey: ['tasks', key, { spec }],
    queryFn: () => api.tasks(key, { spec }),
  });
  const projectWide = useQuery(projectWideQuery(key));
  // Same cache keys as the plans tab (spec filter) and the questions panel.
  const plans = useQuery({
    queryKey: ['plans', key, spec, false],
    queryFn: () => api.plans(key, { spec }),
  });
  const questions = useQuery({
    queryKey: ['questions', key, spec],
    queryFn: () => api.questions(key, { spec }),
  });
  const [allCriteria, setAllCriteria] = useState(false);
  const drawer = useMedia('(max-width: 1100px)');
  const [announce, setAnnounce] = useState('');
  const [showResolved, setShowResolved] = useState(false);
  const [composing, setComposing] = useState<string | null>(null);
  const shownRev = view.data?.revision.number;
  const comments = useQuery({
    queryKey: ['comments', key, spec, shownRev, showResolved],
    queryFn: () => api.comments(key, spec, shownRev!, showResolved),
    enabled: shownRev !== undefined,
  });
  const reqParam = params.get('req');
  const specView: 'content' | 'coverage' =
    params.get('view') === 'coverage' ? 'coverage' : 'content';
  const setView = (v: 'content' | 'coverage') =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (v === 'coverage') next.set('view', 'coverage');
        else next.delete('view');
        return next;
      },
      { replace: true },
    );
  const openTrace = (req: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (req) next.set('req', req);
        else next.delete('req');
        return next;
      },
      { replace: true },
    );
  const role = project.data?.myRole;
  const base = `/projects/${encodeURIComponent(key)}/specs/${encodeURIComponent(spec)}`;

  const refreshAll = async (s?: SpecView) => {
    if (s) qc.setQueryData(['spec', key, spec, s.revision.number], s);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['spec', key, spec] }),
      qc.invalidateQueries({ queryKey: ['revisions', key, spec] }),
      qc.invalidateQueries({ queryKey: ['specs', key] }),
    ]);
  };

  const transition = useMutation({
    mutationFn: (a: { action: Transition; s: SpecView }) =>
      api.transition(key, spec, a.s.revision.number, a.action, a.s.revision.version),
    onSuccess: async (s) => {
      await refreshAll(s);
      navigate(`${base}?revision=${s.revision.number}`, { replace: true });
    },
  });
  const newDraft = useMutation({
    mutationFn: () => api.createDraft(key, spec),
    onSuccess: async (s) => {
      await refreshAll(s);
      navigate(`${base}/revisions/${s.revision.number}/edit`);
    },
  });
  const archive = useMutation({
    mutationFn: (s: SpecView) => api.archive(key, spec, s.version),
    onSuccess: (s) => refreshAll(s),
  });

  const current = view.data;
  const editable = current?.revision.status === 'draft' && canWrite(role) && !current.archived;
  useShortcuts(
    editable
      ? [
          {
            keys: 'e',
            label: 'shortcuts.edit',
            run: () => navigate(`${base}/revisions/${current.revision.number}/edit`),
          },
        ]
      : [],
    [editable, current?.revision.number, base],
  );
  const mayComment = canWrite(role);
  useShortcuts(
    mayComment
      ? [
          {
            keys: 'c',
            label: 'shortcuts.comment',
            run: () => {
              // The anchor containing the focused element; else the requirement opened in trace.
              const el = document.activeElement?.closest<HTMLElement>('[data-anchor]');
              const k =
                el?.dataset.anchor ??
                (reqParam ? anchorKey({ kind: 'requirement', key: reqParam }) : null);
              if (parseAnchorKey(k)) setComposing(k);
              else window.alert(t('comments.noAnchor'));
            },
          },
        ]
      : [],
    [mayComment, reqParam],
  );

  useShortcuts(
    [
      { keys: 'g i', label: 'shortcuts.specContent', run: () => setView('content') },
      { keys: 'g a', label: 'shortcuts.specCoverage', run: () => setView('coverage') },
    ],
    [params],
  );

  // Requirement navigation and the Verknüpfungen panel (UX P1.8): `j`/`J` next/previous
  // requirement (`k` stays „Kontext kopieren“), `l` toggles the panel, Esc closes it.
  const reqKeys = (view.data?.content.requirements ?? []).map((r) => r.key);
  const focusedReq = () =>
    document.activeElement?.closest<HTMLElement>('.spec-content .requirement')?.id ?? null;
  const reqParamRef = useRef(reqParam);
  reqParamRef.current = reqParam;
  const toggleLinks = (req: string | null) => {
    if (!req) return;
    if (reqParamRef.current === req) {
      openTrace(null);
      setAnnounce('');
    } else {
      openTrace(req);
      setAnnounce(t('links.opened', { key: req }));
    }
  };
  const closeLinks = () => {
    const req = reqParamRef.current;
    if (!req) return;
    openTrace(null);
    setAnnounce('');
    focusRequirement(req);
  };
  useShortcuts(
    specView === 'content'
      ? [
          {
            keys: 'j',
            label: 'shortcuts.nextReq',
            run: () => {
              const n = nextRequirement(reqKeys, focusedReq() ?? reqParam, 1);
              if (n) focusRequirement(n);
            },
          },
          {
            keys: 'J',
            label: 'shortcuts.prevReq',
            run: () => {
              const n = nextRequirement(reqKeys, focusedReq() ?? reqParam, -1);
              if (n) focusRequirement(n);
            },
          },
          {
            keys: 'l',
            label: 'shortcuts.links',
            run: () => toggleLinks(focusedReq() ?? reqParam),
          },
        ]
      : [],
    [specView, reqKeys.join(','), reqParam, params],
  );
  useEffect(() => {
    if (!reqParam) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isTypingTarget(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      e.preventDefault();
      closeLinks();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Scroll to a requirement on navigation with a hash (search hit, decision link).
  const loaded = !!view.data;
  useEffect(() => {
    if (!loaded || !location.hash) return;
    document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  }, [loaded, location.hash]);

  if (view.isPending) return <Loading />;
  if (view.error) return <ErrorBox error={view.error} onRetry={() => void view.refetch()} />;
  const s = view.data;
  const r = s.revision;
  const actionError = transition.error ?? newDraft.error ?? archive.error;
  const busy = transition.isPending || newDraft.isPending || archive.isPending;
  const commentsState: CommentsState = {
    project: key,
    spec,
    revision: r.number,
    revisionAuthor: r.author,
    me: me.data,
    role,
    byAnchor: groupThreads(comments.data ?? []),
    showResolved,
    composing,
    setComposing,
  };
  const run = (action: Transition) => {
    if (action === 'reject' && !window.confirm(t('spec.confirmReject', { n: r.number }))) return;
    transition.mutate({ action, s });
  };

  const panelOpen = !!reqParam && specView === 'content';
  const enc = encodeURIComponent;
  const newerDraft = (revisions.data?.items ?? [])
    .filter((x) => x.number > r.number && (x.status === 'draft' || x.status === 'in_review'))
    .sort((a, b) => b.number - a.number)[0];
  const selectView = (vw: 'content' | 'coverage') => {
    setView(vw);
    document.getElementById(`spec-tab-${vw}`)?.focus();
  };
  const openQuestions = () => {
    setView('content');
    requestAnimationFrame(() => {
      const h = document.getElementById('questions-title');
      h?.scrollIntoView({ block: 'start' });
      h?.focus();
    });
  };
  return (
    <section className="spec-page">
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      <header className="page-head-c">
        <Crumbs
          items={[
            { label: t('nav.projects'), to: '/projects' },
            { label: key, to: `/projects/${enc(key)}` },
            { label: t('project.tab.specs'), to: `/projects/${enc(key)}` },
            { label: s.key },
          ]}
        />
        <PageTitle objKey={s.key}>
          {s.title}
          {isSolo(project.data) && (
            <span className="badge solo" title={t('spec.soloModeHelp')}>
              {t('spec.soloMode')}
            </span>
          )}
        </PageTitle>
        <div className="meta-row">
          <StatusBadge status={r.status} />
          <span className="rev-pill" title={t('spec.revision')}>
            r{r.number}
          </span>
          {s.archived && <span className="badge archived">{t('spec.archived')}</span>}
          {r.approvedAt ? (
            <span className="meta">
              {t('spec.approvedOn', { date: formatDate(r.approvedAt) })}
              {r.approvedBy.length > 0 && (
                <>
                  {' '}
                  {t('spec.by')} <b>{r.approvedBy.join(', ')}</b>
                </>
              )}
            </span>
          ) : (
            <span className="meta">
              {t('spec.author')} <ActorName name={r.author} kind={r.authorKind} />
            </span>
          )}
          {r.basedOn !== null && (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <span className="meta">
                {t('spec.basedOn')} <Link to={`${base}?revision=${r.basedOn}`}>r{r.basedOn}</Link>
              </span>
            </>
          )}
          <span className="dot" aria-hidden="true">
            ·
          </span>
          <span className="meta">
            {t('spec.owner')} <b>{s.owner || '–'}</b>
          </span>
          {newerDraft && (
            <>
              <span className="dot" aria-hidden="true">
                ·
              </span>
              <Link className="meta-link" to={`${base}?revision=${newerDraft.number}`}>
                <StatusBadge status={newerDraft.status} label={`r${newerDraft.number}`} />{' '}
                {t('spec.inProgress')}
              </Link>
            </>
          )}
          {s.tags.length > 0 && (
            <span className="tags" aria-label={t('spec.tags')}>
              {s.tags.map((tag) => (
                <span key={tag} className="tag">
                  {tag}
                </span>
              ))}
            </span>
          )}
        </div>
        {!r.approved && (
          <div className="alert warn" role="note">
            <strong>{t('spec.notApproved')}</strong>{' '}
            {s.latestApprovedRevision !== null ? (
              <Link to={`${base}?revision=${s.latestApprovedRevision}`}>
                {t('spec.showApproved', { n: s.latestApprovedRevision })}
              </Link>
            ) : (
              <span>{t('spec.noApproved')}</span>
            )}
          </div>
        )}
        {r.baseOutdated && <div className="alert warn">{t('spec.baseOutdated')}</div>}

        <div className="toolbar page-actions" role="toolbar" aria-label={t('common.actions')}>
          {r.status === 'draft' && canWrite(role) && !s.archived && (
            <>
              <Link className="button primary" to={`${base}/revisions/${r.number}/edit`}>
                {t('spec.editRevision', { n: r.number })} <kbd>e</kbd>
              </Link>
              <button type="button" disabled={busy} onClick={() => run('submit')}>
                {t('spec.submit')}
              </button>
            </>
          )}
          {r.status === 'in_review' && canWrite(role) && (
            <button type="button" disabled={busy} onClick={() => run('withdraw')}>
              {t('spec.withdraw')}
            </button>
          )}
          {r.status === 'in_review' && isMaintainer(role) && (
            <button type="button" className="danger" disabled={busy} onClick={() => run('reject')}>
              {t('spec.reject')}
            </button>
          )}
          {r.status !== 'draft' && canWrite(role) && !s.archived && (
            <button type="button" disabled={busy} onClick={() => newDraft.mutate()}>
              {t('spec.newDraft')}
            </button>
          )}
          <ContextBundleActions
            project={key}
            target={rev !== undefined ? { spec: s.key, revision: rev } : { spec: s.key }}
          />
          <a className="button" href={api.exportUrl(key, spec, r.number)} download>
            {t('spec.export')}
          </a>
          {r.basedOn !== null && (
            <Link className="button ghost" to={`${base}/diff?from=${r.basedOn}&to=${r.number}`}>
              {t('spec.compareWith', { from: r.basedOn, to: r.number })}
            </Link>
          )}
          <MenuButton
            className="ghost more-button"
            align="end"
            menuLabel={t('common.more')}
            label={
              <>
                {t('common.more')} <span aria-hidden="true">▾</span>
              </>
            }
            items={[
              {
                key: 'history-spec',
                to: historyPath(key, 'spec', specObjectId(key, s.key)),
                label: t('history.spec'),
              },
              {
                key: 'history-revision',
                to: historyPath(key, 'spec_revision', revisionObjectId(key, s.key, r.number)),
                label: t('history.revision', { n: r.number }),
              },
              ...(isMaintainer(role) && !s.archived
                ? [
                    {
                      key: 'archive',
                      danger: true,
                      disabled: busy,
                      label: t('spec.archive'),
                      onSelect: () =>
                        window.confirm(t('spec.confirmArchive', { key: s.key })) &&
                        archive.mutate(s),
                    },
                  ]
                : []),
            ]}
          />
        </div>
        {actionError instanceof ApiError && actionError.status === 412 ? (
          <div className="alert warn" role="alert">
            <p>{t('conflict.revision')}</p>
            <button
              type="button"
              onClick={() => {
                transition.reset();
                archive.reset();
                void refreshAll();
              }}
            >
              {t('conflict.reload')}
            </button>
          </div>
        ) : (
          <ErrorBox error={actionError} />
        )}

        <div role="tablist" className="tabs pill-tabs" aria-label={t('spec.views')}>
          {(['content', 'coverage'] as const).map((vw) => (
            <button
              key={vw}
              role="tab"
              type="button"
              id={`spec-tab-${vw}`}
              aria-selected={specView === vw}
              aria-controls={`spec-panel-${vw}`}
              tabIndex={specView === vw ? 0 : -1}
              onClick={() => setView(vw)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft')
                  selectView(vw === 'content' ? 'coverage' : 'content');
              }}
            >
              {t(`spec.view.${vw}` as const)}
              {vw === 'coverage' && coverage.data && (
                <span className="tab-count">
                  {coveredPercent(coverageSummary(coverage.data).requirements)} %
                </span>
              )}
            </button>
          ))}
        </div>
      </header>

      <SpecSummary
        project={key}
        latestApproved={latestApproved}
        coverage={coverage.data}
        decisions={trace.data?.decisions}
        plans={plans.data}
        questions={questions.data}
        onCoverage={() => selectView('coverage')}
        onQuestions={openQuestions}
      />

      <div className={`spec-layout${panelOpen ? ' links-open' : ''}`}>
        <div className="spec-main">
          {specView === 'coverage' ? (
            <div role="tabpanel" id="spec-panel-coverage" aria-labelledby="spec-tab-coverage">
              <CoveragePanel
                project={key}
                spec={spec}
                latestApproved={s.latestApprovedRevision}
                revisions={revisions.data?.items}
                role={role}
              />
            </div>
          ) : (
            <div role="tabpanel" id="spec-panel-content" aria-labelledby="spec-tab-content">
              <div className="toolbar small comments-bar">
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={showResolved}
                    onChange={(e) => setShowResolved(e.target.checked)}
                  />
                  {t('comments.showResolved')}
                </label>
                {comments.data && (
                  <span className="muted">
                    {t('comments.openTotal', {
                      n: comments.data.filter((th) => !th.resolved).length,
                    })}
                  </span>
                )}
                {mayComment && (
                  <span className="muted">
                    <kbd>c</kbd> {t('comments.add')}
                  </span>
                )}
                <span className="spacer" />
                <button
                  type="button"
                  className="ghost small"
                  aria-pressed={allCriteria}
                  onClick={() => setAllCriteria((v) => !v)}
                >
                  {t('spec.allCriteria')}
                </button>
              </div>
              <ErrorBox error={comments.error} />
              <CommentsProvider value={commentsState}>
                <SpecContentView
                  s={s}
                  project={key}
                  trace={trace.data}
                  coverage={coverage.data}
                  tasks={specTasks.data}
                  activeReq={reqParam}
                  onTrace={toggleLinks}
                  allCriteria={allCriteria}
                  threads={commentsState.byAnchor}
                  composing={composing}
                  hash={location.hash}
                />
              </CommentsProvider>
              <QuestionsPanel project={key} target={{ spec: s }} role={role} />
              <ExternalRefs project={key} target={{ spec }} role={role} />
            </div>
          )}
        </div>
        <aside className="spec-side">
          {panelOpen && (
            <RequirementLinksPanel
              key={reqParam}
              project={key}
              req={reqParam}
              shownRevision={r.number}
              shownStatus={r.status}
              coverage={coverage.data}
              canPropose={canWrite(role)}
              onClose={closeLinks}
              drawer={drawer}
            />
          )}
          {project.data && (
            <div className="side-card">
              <ReviewPanel
                project={project.data}
                s={s}
                onApproved={async (v) => {
                  await refreshAll(v);
                  navigate(`${base}?revision=${v.revision.number}`, { replace: true });
                }}
              />
            </div>
          )}
          <section className="side-card" aria-labelledby="spec-decisions">
            <div className="section-head">
              <h2 id="spec-decisions">{t('spec.decisions')}</h2>
              {canWrite(role) && (
                <Link className="small" to={proposePath(key, s.key)}>
                  {t('spec.proposeDecision')}
                </Link>
              )}
            </div>
            <ErrorBox error={trace.error} />
            {trace.isPending && <Loading />}
            {trace.data && (
              <SidebarDecisions
                project={key}
                decisions={trace.data.decisions}
                projectWide={projectWide.data?.items ?? []}
              />
            )}
          </section>
          <div className="side-card">
            <RevisionList
              base={base}
              current={r.number}
              revisions={revisions.data?.items}
              error={revisions.error}
              onCompare={(from, to) => navigate(`${base}/diff?from=${from}&to=${to}`)}
            />
          </div>
        </aside>
      </div>
    </section>
  );
}

function Section({ id, title, body }: { id: TextSection; title: string; body: string }) {
  const anchor: Anchor = { kind: 'section', key: id };
  return (
    <section
      className="spec-section"
      aria-labelledby={anchorDomId(anchor)}
      data-anchor={anchorKey(anchor)}
    >
      <div className="section-head">
        <h2 id={anchorDomId(anchor)} tabIndex={-1}>
          {title}
        </h2>
        <CommentMarker anchor={anchor} />
      </div>
      <Markdown source={body} />
      <AnchorThreads anchor={anchor} />
    </section>
  );
}

/** Spec sidebar „Entscheidungen“ grouped by scope and status (UX P1.5). */
function SidebarDecisions({
  project,
  decisions,
  projectWide,
}: {
  project: string;
  decisions: DecisionSummary[];
  projectWide: DecisionSummary[];
}) {
  const g = sidebarGroups(decisions, projectWide);
  const list = (items: DecisionSummary[]) =>
    items.length === 0 ? (
      <p className="muted small empty">{t('trace.none')}</p>
    ) : (
      <ul className="plain side-decisions">
        {items.map((d) => (
          <li key={d.key}>
            <RefChip
              project={project}
              refKey={d.key}
              kind="adr"
              title={d.title}
              status={d.status}
              excerpt={d.excerpt}
            />
          </li>
        ))}
      </ul>
    );
  return (
    <div className="side-groups">
      <h3>{t('decisions.group.spec', { n: g.spec.length })}</h3>
      {list(g.spec)}
      <details open>
        <summary>{t('decisions.group.project', { n: g.project.length })}</summary>
        {list(g.project)}
      </details>
      {g.proposed.length > 0 && (
        <>
          <h3>{t('decisions.group.proposed', { n: g.proposed.length })}</h3>
          {list(g.proposed)}
        </>
      )}
      <details>
        <summary>{t('decisions.group.inactive', { n: g.inactive.length })}</summary>
        {list(g.inactive)}
      </details>
    </div>
  );
}

/** Link strip under a requirement (UX P1.3): decisions, tasks, evidence, panel link. */
function RequirementStrip({
  project,
  spec,
  req,
  trace,
  coverage,
  tasks,
  shownRevision,
  latestApproved,
  onOpen,
}: {
  project: string;
  spec: string;
  req: string;
  trace: SpecTrace | undefined;
  coverage: CoverageView | undefined;
  tasks: Map<string, TaskSummary>;
  shownRevision: number;
  latestApproved: number | null;
  onOpen: () => void;
}) {
  const sameRev = latestApproved !== null && shownRevision === latestApproved;
  const m = stripModel(req, trace, sameRev ? coverage : undefined, [...tasks.values()]);
  return (
    <div className="req-strip" role="group" aria-label={t('spec.strip.label', { key: req })}>
      <div className="strip-line">
        <span className="strip-label">{t('spec.strip.decisions')}</span>
        <DecisionChips
          project={project}
          items={m.decisions}
          empty={<span className="muted small">{t('spec.strip.none')}</span>}
        />
      </div>
      <div className="strip-line">
        <span className="strip-label">{t('spec.strip.tasks')}</span>
        {m.coverage ? (
          <>
            {m.coverage.tasks.length ? (
              <TaskChips project={project} keys={m.coverage.tasks} tasks={tasks} limit={4} />
            ) : (
              <span className="muted small">{t('spec.strip.noTask')}</span>
            )}
            <span className="strip-meta">
              <span className="sr-only">
                {t('spec.strip.coverage', { status: coverageLabel(m.coverage.status) })},{' '}
              </span>
              {t('spec.strip.evidence', { n: m.coverage.evidence })}
            </span>
          </>
        ) : latestApproved !== null && !sameRev ? (
          <Link
            className="small"
            to={`/projects/${encodeURIComponent(project)}/specs/${encodeURIComponent(spec)}?revision=${latestApproved}&req=${encodeURIComponent(req)}#${encodeURIComponent(req)}`}
          >
            {t('spec.strip.coverageOnly', { n: latestApproved })}
          </Link>
        ) : (
          <span className="muted small">–</span>
        )}
        <span className="spacer" />
        <button type="button" className="ghost small strip-open" onClick={onOpen}>
          {t('spec.strip.open')} <kbd>l</kbd> <span aria-hidden="true">›</span>
        </button>
      </div>
    </div>
  );
}

function SpecContentView({
  s,
  project,
  trace,
  coverage,
  tasks,
  activeReq,
  onTrace,
  allCriteria,
  threads,
  composing,
  hash,
}: {
  s: SpecView;
  project: string;
  trace: SpecTrace | undefined;
  coverage: CoverageView | undefined;
  tasks: TaskSummary[] | undefined;
  activeReq: string | null;
  onTrace: (req: string) => void;
  /** Show the criteria of every requirement (otherwise progressive disclosure). */
  allCriteria: boolean;
  threads: Map<string, unknown[]>;
  composing: string | null;
  hash: string;
}) {
  const c = s.content;
  const taskMap = new Map((tasks ?? []).map((x) => [x.key, x] as const));
  const latest = s.latestApprovedRevision;
  const sameRev = latest !== null && s.revision.number === latest;
  const covReq = new Map(
    (sameRev ? (coverage?.requirements ?? []) : []).map((r) => [r.key, r] as const),
  );
  const covAc = new Map(
    (sameRev ? (coverage?.requirements ?? []) : []).flatMap((r) =>
      r.criteria.map((a) => [a.key, a] as const),
    ),
  );
  const orphans = orphanLinks(
    c.requirements.map((r) => r.key),
    trace,
    tasks,
    s.key,
  );
  // Explicit open/closed choice per requirement; otherwise opened automatically (below).
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  let target = '';
  try {
    target = decodeURIComponent(hash.slice(1));
  } catch {
    target = '';
  }
  const criteriaCount = c.requirements.reduce((n, r) => n + r.criteria.length, 0);
  return (
    <article className="spec-content">
      <Section id="context" title={t('section.context')} body={c.context} />
      <Section id="goals" title={t('section.goals')} body={c.goals} />
      <Section id="nonGoals" title={t('section.nonGoals')} body={c.nonGoals} />
      <section className="spec-section reqs" aria-labelledby="sec-requirements">
        <h2 id="sec-requirements" className="doc-h2">
          {t('section.requirements')}{' '}
          <span className="doc-h2-note">
            {t('spec.reqCounts', { r: c.requirements.length, c: criteriaCount })}
          </span>
        </h2>
        {c.requirements.length === 0 && <p className="muted empty">{t('common.empty')}</p>}
        {c.requirements.map((req) => {
          const active = activeReq === req.key;
          const cov = covReq.get(req.key);
          const acKeys = req.criteria.map((ac) => ac.key);
          const auto =
            allCriteria ||
            active ||
            acKeys.includes(target) ||
            acKeys.some((k) => {
              const ak = anchorKey({ kind: 'criterion', key: k });
              return composing === ak || (threads.get(ak)?.length ?? 0) > 0;
            });
          const open = allCriteria || (toggled[req.key] ?? auto);
          const acsId = `${req.key}-criteria`;
          return (
            <div
              key={req.key}
              className={`requirement${active ? ' active' : ''}`}
              id={req.key}
              tabIndex={-1}
              data-anchor={anchorKey({ kind: 'requirement', key: req.key })}
            >
              <div className="req-head">
                <h3>
                  <button
                    type="button"
                    className="ghost req-key"
                    aria-pressed={active}
                    aria-label={t('spec.traceOpen', { key: req.key })}
                    title={t('spec.traceOpen', { key: req.key })}
                    onClick={() => onTrace(req.key)}
                  >
                    <code>{req.key}</code>
                  </button>
                </h3>
                <span className={`badge prio prio-${req.priority}`}>
                  {priorityLabel(req.priority)}
                </span>
                {cov && <CoverageDot status={cov.status} withLabel pill />}
                <span className="spacer" />
                <CommentMarker anchor={{ kind: 'requirement', key: req.key }} />
              </div>
              <Markdown source={req.text} className="req-text" />
              <RequirementStrip
                project={project}
                spec={s.key}
                req={req.key}
                trace={trace}
                coverage={coverage}
                tasks={taskMap}
                shownRevision={s.revision.number}
                latestApproved={latest}
                onOpen={() => onTrace(req.key)}
              />
              <AnchorThreads anchor={{ kind: 'requirement', key: req.key }} />
              {req.criteria.length === 0 ? (
                <p className="muted small ac-none">{t('spec.noCriteria')}</p>
              ) : (
                <button
                  type="button"
                  className="disclosure ac-toggle"
                  aria-expanded={open}
                  aria-controls={open ? acsId : undefined}
                  disabled={allCriteria}
                  onClick={() => setToggled((m) => ({ ...m, [req.key]: !open }))}
                >
                  <span className="disclosure-mark" aria-hidden="true">
                    {open ? '▾' : '▸'}
                  </span>
                  {t('spec.criteriaCount', { n: req.criteria.length })}
                  {!open && (
                    <span className="ac-marks">
                      {req.criteria.map((ac) => {
                        const st = covAc.get(ac.key)?.status;
                        return st ? <CoverageDot key={ac.key} status={st} /> : null;
                      })}
                    </span>
                  )}
                </button>
              )}
              {open && req.criteria.length > 0 && (
                <ol className="criteria" id={acsId} aria-label={t('section.criteria')}>
                  {req.criteria.map((ac) => {
                    const acCov = covAc.get(ac.key);
                    return (
                      <li
                        key={ac.key}
                        className="criterion"
                        id={ac.key}
                        tabIndex={-1}
                        data-anchor={anchorKey({ kind: 'criterion', key: ac.key })}
                      >
                        <div className="crit-head">
                          <code className="ac-key">{ac.key}</code>
                          <CommentMarker anchor={{ kind: 'criterion', key: ac.key }} />
                          {acCov && (
                            <span className="crit-cov">
                              <CoverageDot status={acCov.status} />
                              <TaskChips
                                project={project}
                                keys={acCov.tasks}
                                tasks={taskMap}
                                limit={3}
                              />
                            </span>
                          )}
                        </div>
                        <Markdown source={ac.text} className="ac-text" />
                        <AnchorThreads anchor={{ kind: 'criterion', key: ac.key }} />
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          );
        })}
        {orphans.length > 0 && (
          <section
            className="orphans alert warn"
            id="orphans"
            tabIndex={-1}
            aria-labelledby="orphans-title"
          >
            <h3 id="orphans-title">{t('spec.orphans.title')}</h3>
            <p className="small">{t('spec.orphans.hint', { n: latest ?? s.revision.number })}</p>
            <ul className="plain">
              {orphans.map((o) => (
                <li key={o.key}>
                  <RefChip
                    project={project}
                    refKey={o.key}
                    kind="req"
                    state="removed"
                    revision={latest}
                    noLink
                  />{' '}
                  <span aria-hidden="true">←</span>{' '}
                  <span className="chips">
                    {o.decisions.map((k) => {
                      const d = trace?.decisions.find((x) => x.key === k);
                      return (
                        <RefChip
                          key={k}
                          project={project}
                          refKey={k}
                          kind="adr"
                          title={d?.title}
                          status={d?.status}
                          excerpt={d?.excerpt}
                        />
                      );
                    })}
                    <TaskChips project={project} keys={o.tasks} tasks={taskMap} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </section>
      <Section id="constraints" title={t('section.constraints')} body={c.constraints} />
      <Section id="openQuestions" title={t('section.openQuestions')} body={c.openQuestions} />
    </article>
  );
}

function RevisionList(props: {
  base: string;
  current: number;
  revisions: RevisionSummary[] | undefined;
  error: unknown;
  onCompare: (from: number, to: number) => void;
}) {
  const { revisions, current } = props;
  const [from, setFrom] = useState<number | ''>('');
  const [to, setTo] = useState<number | ''>('');
  if (props.error) return <ErrorBox error={props.error} />;
  if (!revisions) return <Loading />;
  const sorted = [...revisions].sort((a, b) => b.number - a.number);
  const defFrom = from === '' ? (sorted.find((x) => x.number < current)?.number ?? '') : from;
  const defTo = to === '' ? current : to;
  return (
    <div>
      <h2>{t('revisions.title')}</h2>
      <ol className="revisions">
        {sorted.map((x) => (
          <li key={x.number} aria-current={x.number === current ? 'true' : undefined}>
            <Link to={`${props.base}?revision=${x.number}`}>r{x.number}</Link>{' '}
            <StatusBadge status={x.status} />
            <div className="muted small">
              {x.author} · {formatDate(x.createdAt)}
              {x.basedOn !== null && ` · ${t('revisions.basedOn', { n: x.basedOn })}`}
            </div>
          </li>
        ))}
      </ol>
      {sorted.length > 1 && (
        <form
          className="compare"
          onSubmit={(e) => {
            e.preventDefault();
            if (defFrom !== '') props.onCompare(defFrom, defTo);
          }}
        >
          <h3>{t('diff.compare')}</h3>
          <label className="inline">
            {t('diff.from')}
            <select value={defFrom} onChange={(e) => setFrom(Number(e.target.value))} required>
              <option value="" disabled>
                –
              </option>
              {sorted.map((x) => (
                <option key={x.number} value={x.number}>
                  r{x.number}
                </option>
              ))}
            </select>
          </label>
          <label className="inline">
            {t('diff.to')}
            <select value={defTo} onChange={(e) => setTo(Number(e.target.value))}>
              {sorted.map((x) => (
                <option key={x.number} value={x.number}>
                  r{x.number}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={defFrom === '' || defFrom === defTo}>
            {t('diff.show')}
          </button>
        </form>
      )}
    </div>
  );
}
