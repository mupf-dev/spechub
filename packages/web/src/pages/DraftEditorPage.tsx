import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import { PRIORITIES, type Priority, type SpecView, type TextSection } from '../api/types';
import { ErrorBox, Loading, Markdown, priorityLabel, StatusBadge } from '../components/common';
import { MarkdownEditor } from '../components/MarkdownEditor';
import { t, type MessageKey } from '../i18n';
import {
  lacksGivenWhenThen,
  move,
  toDraft,
  toInput,
  uid,
  type DraftRequirement,
  type DraftState,
} from '../lib/draft';

const BEFORE_REQ: TextSection[] = ['context', 'goals', 'nonGoals'];
const AFTER_REQ: TextSection[] = ['constraints', 'openQuestions'];

export default function DraftEditorPage() {
  const { key = '', spec = '', n = '' } = useParams();
  const revision = Number(n);
  const query = useQuery({
    queryKey: ['spec', key, spec, revision],
    queryFn: () => api.revision(key, spec, revision),
    // Never overwrite local edits by background refetches.
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  });
  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorBox error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <Editor
      key={`${query.data.revision.number}`}
      initial={query.data}
      reload={() => query.refetch()}
    />
  );
}

function Editor({
  initial,
  reload,
}: {
  initial: SpecView;
  reload: () => Promise<{ data?: SpecView | undefined }>;
}) {
  const { key = '', spec = '' } = useParams();
  const qc = useQueryClient();
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState<DraftState>(() => toDraft(initial.content));
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [preview, setPreview] = useState<Set<string>>(new Set());
  const focusNext = useRef<string | null>(null);
  const base = `/projects/${encodeURIComponent(key)}/specs/${encodeURIComponent(spec)}`;
  const specNo = view.number;
  const r = view.revision;

  const update = (fn: (d: DraftState) => DraftState) => {
    setDraft((d) => fn(d));
    setDirty(true);
  };
  const setReq = (id: string, fn: (r: DraftRequirement) => DraftRequirement) =>
    update((d) => ({ ...d, requirements: d.requirements.map((x) => (x.uid === id ? fn(x) : x)) }));
  const togglePreview = (id: string) =>
    setPreview((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const save = useMutation({
    mutationFn: () => api.updateDraft(key, spec, r.number, toInput(draft), r.version),
    onSuccess: (s) => {
      setView(s);
      // Adopt server-assigned numbers for new requirements/criteria.
      setDraft(toDraft(s.content));
      setDirty(false);
      setSavedAt(new Date());
      qc.setQueryData(['spec', key, spec, s.revision.number], s);
      void qc.invalidateQueries({ queryKey: ['specs', key] });
      void qc.invalidateQueries({ queryKey: ['revisions', key, spec] });
      void qc.invalidateQueries({ queryKey: ['spec', key, spec, 'default'] });
    },
  });
  const conflict = save.error instanceof ApiError && save.error.status === 412;

  const doReload = async () => {
    const res = await reload();
    if (res.data) {
      setView(res.data);
      setDraft(toDraft(res.data.content));
      setDirty(false);
      save.reset();
    }
  };

  // Ctrl/Cmd+S saves, also from inside CodeMirror.
  const saveRef = useRef(() => {});
  saveRef.current = () => {
    if (!save.isPending && r.status === 'draft') save.mutate();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  useEffect(() => {
    if (focusNext.current) {
      document.getElementById(focusNext.current)?.focus();
      focusNext.current = null;
    }
  });

  if (r.status !== 'draft') {
    return (
      <section>
        <div className="alert warn" role="alert">
          {t('editor.notDraft', { n: r.number })} <StatusBadge status={r.status} />
        </div>
        <Link to={`${base}?revision=${r.number}`}>{t('editor.back')}</Link>
      </section>
    );
  }

  const textSection = (s: TextSection) => (
    <section key={s} className="spec-section edit">
      <div className="section-head">
        <h2 id={`h-${s}`}>{t(`section.${s}` as const)}</h2>
        <PreviewToggle on={preview.has(s)} onToggle={() => togglePreview(s)} />
      </div>
      {preview.has(s) ? (
        <Markdown source={draft[s]} />
      ) : (
        <MarkdownEditor
          value={draft[s]}
          label={t(`section.${s}` as const)}
          onChange={(v) => update((d) => ({ ...d, [s]: v }))}
        />
      )}
    </section>
  );

  const addRequirement = () => {
    const id = uid();
    focusNext.current = `prio-${id}`;
    update((d) => ({
      ...d,
      requirements: [
        ...d.requirements,
        { uid: id, number: null, priority: 'must', text: '', criteria: [] },
      ],
    }));
  };

  return (
    <section className="editor">
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> /{' '}
        <Link to={`/projects/${encodeURIComponent(key)}`}>{key}</Link> /{' '}
        <Link to={`${base}?revision=${r.number}`}>{view.key}</Link> / {t('editor.title')}
      </nav>
      <div className="page-head sticky">
        <h1 className="page-title editor-title">
          <span className="title-key">{view.key}</span> {view.title}{' '}
          <span className="rev-pill">r{r.number}</span> <StatusBadge status={r.status} />
        </h1>
        <div className="actions">
          <span className="muted small" role="status">
            {dirty
              ? t('editor.unsaved')
              : savedAt
                ? t('editor.savedAt', { time: savedAt.toLocaleTimeString() })
                : ''}
          </span>
          <button
            type="button"
            className="primary"
            onClick={() => save.mutate()}
            disabled={save.isPending}
          >
            {t('common.save')} <kbd>{t('keys.save')}</kbd>
          </button>
          <Link
            className="button"
            to={`${base}?revision=${r.number}`}
            onClick={(e) => {
              if (dirty && !window.confirm(t('editor.confirmLeave'))) e.preventDefault();
            }}
          >
            {t('editor.done')}
          </Link>
        </div>
      </div>
      {conflict ? (
        <div className="alert warn" role="alert">
          <p>{t('conflict.draft')}</p>
          <div className="actions">
            <button type="button" onClick={() => void doReload()}>
              {t('conflict.reloadDiscard')}
            </button>
            <button type="button" onClick={() => save.reset()}>
              {t('conflict.keep')}
            </button>
          </div>
        </div>
      ) : (
        <ErrorBox error={save.error} />
      )}

      {BEFORE_REQ.map(textSection)}

      <section className="spec-section edit" aria-labelledby="h-requirements">
        <div className="section-head">
          <h2 id="h-requirements">{t('section.requirements')}</h2>
          <button type="button" onClick={addRequirement}>
            {t('editor.addRequirement')}
          </button>
        </div>
        {draft.requirements.length === 0 && <p className="muted empty">{t('common.empty')}</p>}
        {draft.requirements.map((req, i) => {
          const label =
            req.number !== null ? `REQ-${specNo}.${req.number}` : t('editor.newRequirement');
          return (
            <div key={req.uid} className="requirement edit" role="group" aria-label={label}>
              <div className="section-head">
                <h3>
                  <code>{label}</code>
                </h3>
                <label className="inline">
                  {t('editor.priority')}
                  <select
                    id={`prio-${req.uid}`}
                    value={req.priority}
                    onChange={(e) =>
                      setReq(req.uid, (x) => ({ ...x, priority: e.target.value as Priority }))
                    }
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {priorityLabel(p)}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="spacer" />
                <IconButton
                  label="editor.moveUp"
                  text="↑"
                  disabled={i === 0}
                  onClick={() => {
                    focusNext.current = `up-${req.uid}`;
                    update((d) => ({ ...d, requirements: move(d.requirements, i, i - 1) }));
                  }}
                  id={`up-${req.uid}`}
                />
                <IconButton
                  label="editor.moveDown"
                  text="↓"
                  disabled={i === draft.requirements.length - 1}
                  onClick={() => {
                    focusNext.current = `down-${req.uid}`;
                    update((d) => ({ ...d, requirements: move(d.requirements, i, i + 1) }));
                  }}
                  id={`down-${req.uid}`}
                />
                <PreviewToggle on={preview.has(req.uid)} onToggle={() => togglePreview(req.uid)} />
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    if (
                      req.text.trim() &&
                      !window.confirm(t('editor.confirmRemoveRequirement', { label }))
                    )
                      return;
                    update((d) => ({
                      ...d,
                      requirements: d.requirements.filter((x) => x.uid !== req.uid),
                    }));
                  }}
                >
                  {t('editor.remove')}
                </button>
              </div>
              {preview.has(req.uid) ? (
                <Markdown source={req.text} />
              ) : (
                <MarkdownEditor
                  value={req.text}
                  label={t('editor.requirementText', { label })}
                  onChange={(v) => setReq(req.uid, (x) => ({ ...x, text: v }))}
                />
              )}
              <div className="criteria">
                <h4>{t('section.criteria')}</h4>
                {req.criteria.map((ac) => {
                  const acLabel =
                    ac.number !== null && req.number !== null
                      ? `AC-${specNo}.${req.number}.${ac.number}`
                      : t('editor.newCriterion');
                  return (
                    <div key={ac.uid} className="criterion edit" role="group" aria-label={acLabel}>
                      <div className="section-head">
                        <code>{acLabel}</code>
                        <span className="spacer" />
                        <PreviewToggle
                          on={preview.has(ac.uid)}
                          onToggle={() => togglePreview(ac.uid)}
                        />
                        <button
                          type="button"
                          className="danger"
                          onClick={() =>
                            setReq(req.uid, (x) => ({
                              ...x,
                              criteria: x.criteria.filter((c) => c.uid !== ac.uid),
                            }))
                          }
                        >
                          {t('editor.remove')}
                        </button>
                      </div>
                      {preview.has(ac.uid) ? (
                        <Markdown source={ac.text} />
                      ) : (
                        <MarkdownEditor
                          value={ac.text}
                          minLines={2}
                          label={t('editor.criterionText', { label: acLabel })}
                          placeholder={t('editor.gwtPlaceholder')}
                          onChange={(v) =>
                            setReq(req.uid, (x) => ({
                              ...x,
                              criteria: x.criteria.map((c) =>
                                c.uid === ac.uid ? { ...c, text: v } : c,
                              ),
                            }))
                          }
                        />
                      )}
                      {lacksGivenWhenThen(ac.text) && (
                        <p className="hint" role="note">
                          {t('editor.gwtHint')}
                        </p>
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() =>
                    setReq(req.uid, (x) => ({
                      ...x,
                      criteria: [...x.criteria, { uid: uid(), number: null, text: '' }],
                    }))
                  }
                >
                  {t('editor.addCriterion')}
                </button>
              </div>
            </div>
          );
        })}
        {draft.requirements.length > 0 && (
          <button type="button" onClick={addRequirement}>
            {t('editor.addRequirement')}
          </button>
        )}
      </section>

      {AFTER_REQ.map(textSection)}
    </section>
  );
}

function PreviewToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="ghost" aria-pressed={on} onClick={onToggle}>
      {on ? t('editor.edit') : t('editor.preview')}
    </button>
  );
}

function IconButton(p: {
  label: MessageKey;
  text: string;
  disabled: boolean;
  onClick: () => void;
  id: string;
}) {
  return (
    <button
      type="button"
      id={p.id}
      className="ghost icon"
      aria-label={t(p.label)}
      title={t(p.label)}
      disabled={p.disabled}
      onClick={p.onClick}
    >
      {p.text}
    </button>
  );
}
