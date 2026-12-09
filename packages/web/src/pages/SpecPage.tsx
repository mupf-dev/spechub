import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import type { Anchor, ProjectRole, RevisionSummary, SpecView, TextSection } from '../api/types';
import {
  AnchorThreads,
  CommentMarker,
  CommentsProvider,
  type CommentsState,
} from '../components/comments';
import { ErrorBox, Loading, Markdown, priorityLabel, StatusBadge } from '../components/common';
import { ActorName } from '../components/audit';
import { ContextBundleActions } from '../components/ContextBundle';
import { DecisionMiniList } from '../components/decisions';
import { useShortcuts } from '../components/shortcuts';
import { formatDate, t } from '../i18n';
import { anchorDomId, anchorKey, groupThreads, parseAnchorKey } from '../lib/anchors';
import { historyPath, revisionObjectId, specObjectId } from '../lib/audit';
import { decisionPath } from '../lib/decision';
import { isSolo } from '../lib/review';
import { CoveragePanel } from './spec/CoveragePanel';
import { ExternalRefs } from './spec/ExternalRefs';
import { QuestionsPanel } from './spec/QuestionsPanel';
import { ReviewPanel } from './spec/ReviewPanel';
import { proposePath, TracePanel } from './spec/TracePanel';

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
  const decisionsByReq = new Map(
    (trace.data?.requirements ?? []).map((r) => [r.key, r.decisions] as const),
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

  return (
    <section className="spec-layout">
      <div className="spec-main">
        <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
          <Link to="/projects">{t('nav.projects')}</Link> /{' '}
          <Link to={`/projects/${encodeURIComponent(key)}`}>{key}</Link> / <code>{s.key}</code>
        </nav>
        <header className="spec-head">
          <h1>
            <code>{s.key}</code> {s.title}
            {isSolo(project.data) && (
              <span className="badge solo" title={t('spec.soloModeHelp')}>
                {t('spec.soloMode')}
              </span>
            )}
          </h1>
          <dl className="meta">
            <dt>{t('spec.owner')}</dt>
            <dd>{s.owner || '–'}</dd>
            <dt>{t('spec.tags')}</dt>
            <dd>
              {s.tags.length
                ? s.tags.map((tag) => (
                    <span key={tag} className="tag">
                      {tag}
                    </span>
                  ))
                : '–'}
            </dd>
            <dt>{t('spec.revision')}</dt>
            <dd>
              r{r.number} <StatusBadge status={r.status} />
              {s.archived && <span className="badge archived">{t('spec.archived')}</span>}
            </dd>
            <dt>{t('spec.author')}</dt>
            <dd>
              <ActorName name={r.author} kind={r.authorKind} />
            </dd>
            {r.basedOn !== null && (
              <>
                <dt>{t('spec.basedOn')}</dt>
                <dd>
                  <Link to={`${base}?revision=${r.basedOn}`}>r{r.basedOn}</Link>
                </dd>
              </>
            )}
            {r.approvedAt && (
              <>
                <dt>{t('spec.approvedAt')}</dt>
                <dd>
                  {formatDate(r.approvedAt)}
                  {r.approvedBy.length > 0 && ` – ${r.approvedBy.join(', ')}`}
                </dd>
              </>
            )}
          </dl>
        </header>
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

        <div className="toolbar" role="toolbar" aria-label={t('common.actions')}>
          {r.status === 'draft' && canWrite(role) && !s.archived && (
            <>
              <Link className="button primary" to={`${base}/revisions/${r.number}/edit`}>
                {t('spec.edit')} <kbd>e</kbd>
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
            <>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => run('reject')}
              >
                {t('spec.reject')}
              </button>
            </>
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
          <Link className="button" to={historyPath(key, 'spec', specObjectId(key, s.key))}>
            {t('history.spec')}
          </Link>
          <Link
            className="button"
            to={historyPath(key, 'spec_revision', revisionObjectId(key, s.key, r.number))}
          >
            {t('history.revision', { n: r.number })}
          </Link>
          {isMaintainer(role) && !s.archived && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                window.confirm(t('spec.confirmArchive', { key: s.key })) && archive.mutate(s)
              }
            >
              {t('spec.archive')}
            </button>
          )}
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

        <div role="tablist" className="tabs" aria-label={t('spec.views')}>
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
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  const next = vw === 'content' ? 'coverage' : 'content';
                  setView(next);
                  document.getElementById(`spec-tab-${next}`)?.focus();
                }
              }}
            >
              {t(`spec.view.${vw}` as const)}
            </button>
          ))}
        </div>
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
            </div>
            <ErrorBox error={comments.error} />
            <CommentsProvider value={commentsState}>
              <SpecContentView
                s={s}
                project={key}
                decisionsByReq={decisionsByReq}
                activeReq={reqParam}
                onTrace={(req) => openTrace(req === reqParam ? null : req)}
              />
            </CommentsProvider>
            <QuestionsPanel project={key} target={{ spec: s }} role={role} />
            <ExternalRefs project={key} target={{ spec }} role={role} />
          </div>
        )}
      </div>
      <aside className="spec-side">
        {project.data && (
          <ReviewPanel
            project={project.data}
            s={s}
            onApproved={async (v) => {
              await refreshAll(v);
              navigate(`${base}?revision=${v.revision.number}`, { replace: true });
            }}
          />
        )}
        {reqParam && (
          <TracePanel
            project={key}
            req={reqParam}
            canPropose={canWrite(role)}
            onClose={() => openTrace(null)}
          />
        )}
        <section aria-labelledby="spec-decisions">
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
          {trace.data && <DecisionMiniList project={key} items={trace.data.decisions} />}
        </section>
        <RevisionList
          base={base}
          current={r.number}
          revisions={revisions.data?.items}
          error={revisions.error}
          onCompare={(from, to) => navigate(`${base}/diff?from=${from}&to=${to}`)}
        />
      </aside>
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

function SpecContentView({
  s,
  project,
  decisionsByReq,
  activeReq,
  onTrace,
}: {
  s: SpecView;
  project: string;
  decisionsByReq: Map<string, string[]>;
  activeReq: string | null;
  onTrace: (req: string) => void;
}) {
  const c = s.content;
  return (
    <article className="spec-content">
      <Section id="context" title={t('section.context')} body={c.context} />
      <Section id="goals" title={t('section.goals')} body={c.goals} />
      <Section id="nonGoals" title={t('section.nonGoals')} body={c.nonGoals} />
      <section className="spec-section" aria-labelledby="sec-requirements">
        <h2 id="sec-requirements">{t('section.requirements')}</h2>
        <p className="muted small">{t('section.criteriaNested')}</p>
        {c.requirements.length === 0 && <p className="muted empty">{t('common.empty')}</p>}
        {c.requirements.map((req) => (
          <div
            key={req.key}
            className={`requirement${activeReq === req.key ? ' active' : ''}`}
            id={req.key}
            tabIndex={-1}
            data-anchor={anchorKey({ kind: 'requirement', key: req.key })}
          >
            <h3>
              <button
                type="button"
                className="ghost req-key"
                aria-pressed={activeReq === req.key}
                title={t('spec.traceOpen', { key: req.key })}
                onClick={() => onTrace(req.key)}
              >
                <code>{req.key}</code>
              </button>{' '}
              <span className={`badge prio-${req.priority}`}>{priorityLabel(req.priority)}</span>
              {(decisionsByReq.get(req.key) ?? []).length > 0 && (
                <span className="chips" aria-label={t('spec.decisionsFor', { key: req.key })}>
                  {decisionsByReq.get(req.key)!.map((adr) => (
                    <Link key={adr} className="chip adr" to={decisionPath(project, adr)}>
                      {adr}
                    </Link>
                  ))}
                </span>
              )}
              <CommentMarker anchor={{ kind: 'requirement', key: req.key }} />
            </h3>
            <Markdown source={req.text} />
            <AnchorThreads anchor={{ kind: 'requirement', key: req.key }} />
            <div className="criteria" aria-label={t('section.criteria')}>
              <h4>{t('section.criteria')}</h4>
              {req.criteria.length === 0 && <p className="muted empty">{t('common.empty')}</p>}
              {req.criteria.map((ac) => (
                <div
                  key={ac.key}
                  className="criterion"
                  id={ac.key}
                  tabIndex={-1}
                  data-anchor={anchorKey({ kind: 'criterion', key: ac.key })}
                >
                  <code>{ac.key}</code>
                  <CommentMarker anchor={{ kind: 'criterion', key: ac.key }} />
                  <Markdown source={ac.text} />
                  <AnchorThreads anchor={{ kind: 'criterion', key: ac.key }} />
                </div>
              ))}
            </div>
          </div>
        ))}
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
