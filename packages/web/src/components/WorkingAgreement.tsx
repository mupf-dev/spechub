import { lazy, Suspense, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { WorkingAgreementView } from '../api/types';
import { formatDate, t } from '../i18n';
import { editorStartText, hasAgreementChange, withPrevious } from '../lib/working-agreement';
import { ConflictOrError, ErrorBox, Loading, Markdown } from './common';
import { TextDiff } from './diff';
import { useToast } from './toast';

const MarkdownField = lazy(() => import('./MarkdownField'));

/**
 * „Arbeitsweise“ (REQ-1.32): the working agreement of a project (`project` = key) or the
 * workspace default (`project` = null). Shows the effective text, lets maintainers (project)
 * or workspace admins (default) save a new version with a note, and lists the versions with a
 * diff to the predecessor. Agents only read it (MCP get_working_agreement, context bundle).
 */
export function WorkingAgreementPanel({ project }: { project: string | null }) {
  const queryKey = ['workingAgreement', project ?? '@workspace'];
  const agreement = useQuery({ queryKey, queryFn: () => api.workingAgreement(project) });
  const [editing, setEditing] = useState(false);
  if (agreement.isPending) return <Loading />;
  if (agreement.error)
    return <ErrorBox error={agreement.error} onRetry={() => void agreement.refetch()} />;
  const a = agreement.data;
  return (
    <div className="working-agreement">
      <p className="muted small">
        {t(project === null ? 'agreement.introWorkspace' : 'agreement.intro')}
      </p>
      <p className="meta-row small" role="status">
        <span className="badge">{t(`agreement.source.${a.source}` as const)}</span>
        {a.effectiveVersion > 0 && (
          <span className="meta">
            {t('agreement.versionBy', {
              n: a.effectiveVersion,
              who: a.updatedBy ?? '–',
              when: formatDate(a.updatedAt),
            })}
          </span>
        )}
      </p>
      {editing ? (
        <Editor
          key={a.version}
          a={a}
          onDone={() => setEditing(false)}
          queryKey={queryKey}
          project={project}
        />
      ) : (
        <>
          <div className="md-preview">
            {a.source === 'none' ? (
              <p className="muted">{t('agreement.none')}</p>
            ) : (
              <Markdown source={a.text} />
            )}
          </div>
          {a.canEdit ? (
            <div className="actions">
              <button type="button" className="primary" onClick={() => setEditing(true)}>
                {t(
                  project !== null && a.source !== 'project'
                    ? 'agreement.createOwn'
                    : 'agreement.edit',
                )}
              </button>
            </div>
          ) : (
            <p className="muted small">
              {t(project === null ? 'agreement.adminOnly' : 'agreement.maintainerOnly')}
            </p>
          )}
        </>
      )}
      <History project={project} />
    </div>
  );
}

function Editor({
  a,
  project,
  queryKey,
  onDone,
}: {
  a: WorkingAgreementView;
  project: string | null;
  queryKey: string[];
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState(editorStartText(a));
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: (body: string) =>
      api.saveWorkingAgreement(project, { text: body, note }, a.version),
    onSuccess: async (v) => {
      qc.setQueryData(queryKey, v);
      await qc.invalidateQueries({ queryKey: [...queryKey, 'history'] });
      toast(t('agreement.saved', { n: v.version }));
      onDone();
    },
  });
  const changed = hasAgreementChange(a, text);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(text);
      }}
    >
      <Suspense fallback={<Loading />}>
        <MarkdownField
          label={t('agreement.text')}
          value={text}
          onChange={setText}
          minLines={12}
          id="agreement-text"
        />
      </Suspense>
      <label>
        {t('agreement.note')}
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={500}
          placeholder={t('agreement.notePlaceholder')}
        />
      </label>
      <ConflictOrError
        error={save.error}
        message={t('agreement.conflict')}
        onReload={() => {
          save.reset();
          void qc.invalidateQueries({ queryKey });
          onDone();
        }}
      />
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={save.isPending || !changed || (project === null && text.trim() === '')}
        >
          {t('agreement.save')}
        </button>
        {project !== null && a.source === 'project' && (
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => window.confirm(t('agreement.confirmReset')) && save.mutate('')}
          >
            {t('agreement.reset')}
          </button>
        )}
        <button type="button" className="ghost" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function History({ project }: { project: string | null }) {
  const history = useQuery({
    queryKey: ['workingAgreement', project ?? '@workspace', 'history'],
    queryFn: () => api.workingAgreementHistory(project),
  });
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section aria-labelledby={`agreement-history-${project ?? 'ws'}`}>
      <h3 id={`agreement-history-${project ?? 'ws'}`}>{t('agreement.history')}</h3>
      {history.isPending && <Loading />}
      <ErrorBox error={history.error} onRetry={() => void history.refetch()} />
      {history.data && history.data.length === 0 && (
        <p className="muted">{t('agreement.historyEmpty')}</p>
      )}
      {history.data && history.data.length > 0 && (
        <ol className="plain">
          {withPrevious(history.data).map(({ version: v, previous }) => (
            <li key={v.version}>
              <button
                type="button"
                className="ghost small"
                aria-expanded={open === v.version}
                onClick={() => setOpen(open === v.version ? null : v.version)}
              >
                {t('agreement.versionBy', {
                  n: v.version,
                  who: v.author,
                  when: formatDate(v.createdAt),
                })}
              </button>
              {v.note && <span className="muted small"> – {v.note}</span>}
              {v.text.trim() === '' && (
                <span className="muted small"> ({t('agreement.resetEntry')})</span>
              )}
              {open === v.version && <TextDiff before={previous?.text ?? null} after={v.text} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
