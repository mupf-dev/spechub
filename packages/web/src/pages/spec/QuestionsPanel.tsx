import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { ProjectRole, QuestionStatus, QuestionView, SpecView } from '../../api/types';
import { actorKindLabel } from '../../components/audit';
import { anchorLabel } from '../../components/comments';
import { ConflictOrError, ErrorBox, Loading, Markdown } from '../../components/common';
import { formatDate, t } from '../../i18n';
import {
  anchorDomId,
  anchorKey,
  anchorsOf,
  parseAnchorKey,
  questionDomId,
} from '../../lib/anchors';
import { followUpRevision } from '../../lib/audit';
import { decisionPath } from '../../lib/decision';
import { isContributor, isMaintainerRole } from '../../lib/review';

type Filter = QuestionStatus | 'all';
const FILTERS: Filter[] = ['open', 'answered', 'all'];

/** Questions on a spec (REQ-1.15): ask, answer, reopen, follow-ups (ADR / change draft). */
export function QuestionsPanel({
  project,
  s,
  role,
}: {
  project: string;
  s: SpecView;
  role: ProjectRole | null | undefined;
}) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('open');
  const [asking, setAsking] = useState(false);
  const listKey = ['questions', project, s.key];
  const questions = useQuery({
    queryKey: listKey,
    queryFn: () => api.questions(project, { spec: s.key }),
  });
  const all = questions.data ?? [];
  const shown = filter === 'all' ? all : all.filter((q) => q.status === filter);
  const openBlocking = all.filter((q) => q.status === 'open' && q.blocking).length;
  const count = (f: Filter) =>
    f === 'all' ? all.length : all.filter((q) => q.status === f).length;

  return (
    <section className="spec-section questions" aria-labelledby="questions-title">
      <div className="section-head">
        <h2 id="questions-title" tabIndex={-1}>
          {t('questions.title')}
        </h2>
        {openBlocking > 0 && (
          <span className="badge blocking">{t('questions.openBlocking', { n: openBlocking })}</span>
        )}
        <div className="seg" role="group" aria-label={t('questions.filter')}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="ghost small"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {t(`questions.${f}` as const)} ({count(f)})
            </button>
          ))}
        </div>
        {isContributor(role) && !asking && (
          <button type="button" className="small" onClick={() => setAsking(true)}>
            {t('questions.ask')}
          </button>
        )}
      </div>
      {asking && (
        <AskForm
          project={project}
          s={s}
          onDone={() => {
            setAsking(false);
            setFilter('open');
            void qc.invalidateQueries({ queryKey: listKey });
          }}
          onCancel={() => setAsking(false)}
        />
      )}
      {questions.isPending && <Loading />}
      <ErrorBox error={questions.error} onRetry={() => void questions.refetch()} />
      {questions.data && shown.length === 0 && <p className="muted empty">{t('questions.none')}</p>}
      <ul className="plain question-list">
        {shown.map((q) => (
          <QuestionItem key={q.id} project={project} s={s} q={q} role={role} listKey={listKey} />
        ))}
      </ul>
    </section>
  );
}

function AskForm({
  project,
  s,
  onDone,
  onCancel,
}: {
  project: string;
  s: SpecView;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [blocking, setBlocking] = useState(false);
  const [anchor, setAnchor] = useState('');
  const ask = useMutation({
    mutationFn: () =>
      api.askQuestion(project, {
        spec: s.key,
        anchor: parseAnchorKey(anchor),
        text: text.trim(),
        blocking,
      }),
    onSuccess: onDone,
  });
  return (
    <form
      className="card form"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) ask.mutate();
      }}
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
    >
      <label>
        {t('questions.text')}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          maxLength={20000}
          required
          autoFocus
        />
      </label>
      <label className="inline">
        {t('questions.anchor')}
        <select value={anchor} onChange={(e) => setAnchor(e.target.value)}>
          <option value="">{t('questions.noAnchor')}</option>
          {anchorsOf(s.content).map((a) => (
            <option key={anchorKey(a)} value={anchorKey(a)}>
              {a.kind === 'criterion' ? '  ' : ''}
              {anchorLabel(a)}
            </option>
          ))}
        </select>
      </label>
      <label className="inline">
        <input type="checkbox" checked={blocking} onChange={(e) => setBlocking(e.target.checked)} />
        {t('questions.blocking')}
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={!text.trim() || ask.isPending}>
          {t('questions.submit')}
        </button>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
      <ErrorBox error={ask.error} />
    </form>
  );
}

function QuestionItem({
  project,
  s,
  q,
  role,
  listKey,
}: {
  project: string;
  s: SpecView;
  q: QuestionView;
  role: ProjectRole | null | undefined;
  listKey: unknown[];
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [answering, setAnswering] = useState(false);
  const [answer, setAnswer] = useState('');
  const base = `/projects/${encodeURIComponent(project)}/specs/${encodeURIComponent(s.key)}`;
  const refresh = () => qc.invalidateQueries({ queryKey: listKey });

  const answerM = useMutation({
    mutationFn: () => api.answerQuestion(project, q.id, answer.trim(), q.version),
    onSuccess: async () => {
      setAnswering(false);
      setAnswer('');
      await refresh();
    },
  });
  const reopen = useMutation({
    mutationFn: () => api.reopenQuestion(project, q.id, q.version),
    onSuccess: refresh,
  });
  const toAdr = useMutation({
    mutationFn: () => api.decisionFromQuestion(project, q.id),
    onSuccess: async (d) => {
      qc.setQueryData(['decision', project, d.key], d);
      await Promise.all([
        refresh(),
        qc.invalidateQueries({ queryKey: ['decisions', project] }),
        qc.invalidateQueries({ queryKey: ['specTrace', project] }),
      ]);
      navigate(decisionPath(project, d.key));
    },
  });
  const toDraft = useMutation({
    mutationFn: () => api.draftFromQuestion(project, q.id),
    onSuccess: async (v) => {
      await Promise.all([
        refresh(),
        qc.invalidateQueries({ queryKey: ['revisions', project, s.key] }),
        qc.invalidateQueries({ queryKey: ['specs', project] }),
      ]);
      navigate(`${base}/revisions/${v.revision.number}/edit`);
    },
  });
  const busy = answerM.isPending || reopen.isPending || toAdr.isPending || toDraft.isPending;
  const error = answerM.error ?? reopen.error ?? toAdr.error ?? toDraft.error;

  return (
    <li id={questionDomId(q.id)} tabIndex={-1} className={`question status-q-${q.status}`}>
      <div className="small">
        <span
          className={`badge ${q.status === 'answered' ? 'status-approved' : 'status-in_review'}`}
        >
          {t(`questions.${q.status}` as const)}
        </span>
        {q.blocking && <span className="badge blocking">{t('questions.blockingBadge')}</span>}
        {q.anchor && (
          <a
            className="chip"
            href={`#${anchorDomId(q.anchor)}`}
            onClick={(e) => {
              e.preventDefault();
              const el = document.getElementById(anchorDomId(q.anchor!));
              el?.scrollIntoView({ block: 'center' });
              el?.focus({ preventScroll: true });
            }}
          >
            {anchorLabel(q.anchor)}
          </a>
        )}{' '}
        <span className="muted">
          {t('questions.askedBy', { who: q.askedBy, date: formatDate(q.askedAt) })}
          {q.askedByKind !== 'human' && ` (${actorKindLabel(q.askedByKind)})`}
        </span>
      </div>
      <Markdown source={q.text} />
      {q.status === 'answered' && q.answer !== null && (
        <div className="answer">
          <div className="muted small">
            {t('questions.answeredBy', {
              who: q.answeredBy ?? '–',
              date: formatDate(q.answeredAt),
            })}
          </div>
          <Markdown source={q.answer} />
        </div>
      )}
      {q.followUps.length > 0 && (
        <div className="small">
          <span className="muted">{t('questions.followUps')}:</span>{' '}
          {q.followUps.map((f) => {
            const n = f.type === 'revision' ? followUpRevision(f.key) : null;
            const to =
              f.type === 'decision'
                ? decisionPath(project, f.key)
                : n !== null
                  ? `${base}?revision=${n}`
                  : base;
            return (
              <Link key={`${f.type}-${f.key}`} className="chip adr" to={to}>
                {f.type === 'decision' ? f.key : t('questions.followUpRevision', { key: f.key })}
              </Link>
            );
          })}
        </div>
      )}
      <div className="actions small">
        {q.status === 'open' && isContributor(role) && !answering && (
          <button type="button" className="ghost" onClick={() => setAnswering(true)}>
            {t('questions.answer')}
          </button>
        )}
        {q.status === 'answered' && isMaintainerRole(role) && (
          <button type="button" className="ghost" disabled={busy} onClick={() => reopen.mutate()}>
            {t('questions.reopen')}
          </button>
        )}
        {q.status === 'answered' && isContributor(role) && (
          <>
            <button type="button" disabled={busy} onClick={() => toAdr.mutate()}>
              {t('questions.toAdr')}
            </button>
            <button type="button" disabled={busy} onClick={() => toDraft.mutate()}>
              {t('questions.toDraft')}
            </button>
          </>
        )}
      </div>
      {answering && (
        <form
          className="comment-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (answer.trim()) answerM.mutate();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAnswering(false);
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && answer.trim()) {
              e.preventDefault();
              answerM.mutate();
            }
          }}
        >
          <label className="small">
            {t('questions.answerLabel')}
            <textarea
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              rows={3}
              maxLength={20000}
              required
              autoFocus
            />
          </label>
          <div className="actions">
            <button type="submit" className="primary" disabled={!answer.trim() || busy}>
              {t('questions.saveAnswer')}
            </button>
            <button type="button" onClick={() => setAnswering(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      <ConflictOrError
        error={error}
        message={t('questions.conflict')}
        onReload={() => {
          answerM.reset();
          reopen.reset();
          void refresh();
        }}
      />
    </li>
  );
}
