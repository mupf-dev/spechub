import { lazy, Suspense, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { DecisionInput, DecisionView } from '../api/types';
import {
  ConflictOrError,
  DecisionStatusBadge,
  ErrorBox,
  Loading,
  Markdown,
  scopeLabel,
} from '../components/common';
import { LinkChips, LinkPicker, OriginText } from '../components/decisions';
import { useShortcuts } from '../components/shortcuts';
import { formatDate, t } from '../i18n';
import { decisionObjectId, historyPath } from '../lib/audit';
import { decisionActions, decisionPath, fromView, sortKeys } from '../lib/decision';

const DecisionForm = lazy(() => import('../components/DecisionForm'));

export function DecisionPage() {
  const { key = '', adr = '' } = useParams();
  const qc = useQueryClient();
  const project = useQuery({ queryKey: ['project', key], queryFn: () => api.project(key) });
  const query = useQuery({
    queryKey: ['decision', key, adr],
    queryFn: () => api.decision(key, adr),
  });
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  // Remounts the edit form after a conflict reload.
  const [formGen, setFormGen] = useState(0);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [supersedes, setSupersedes] = useState('');
  const [editLinks, setEditLinks] = useState<{ specs: string[]; requirements: string[] } | null>(
    null,
  );

  const d = query.data;
  const actions = decisionActions(project.data?.myRole, d?.status ?? 'rejected');

  const accepted = useQuery({
    queryKey: ['decisions', key, { status: 'accepted' }],
    queryFn: () => api.decisions(key, { status: 'accepted' }),
    enabled: actions.decide,
  });

  const adopt = async (v: DecisionView) => {
    qc.setQueryData(['decision', key, adr], v);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['decisions', key] }),
      qc.invalidateQueries({ queryKey: ['specTrace', key] }),
      qc.invalidateQueries({ queryKey: ['reqTrace', key] }),
      // A supersede also changes the superseded decision.
      qc.invalidateQueries({ queryKey: ['decision', key] }),
    ]);
  };

  const save = useMutation({
    mutationFn: (input: DecisionInput) => api.updateDecision(key, adr, input, d!.version),
    onSuccess: async (v) => {
      setEditing(false);
      setDirty(false);
      await adopt(v);
    },
  });
  const decide = useMutation({
    mutationFn: (
      a: { action: 'accept'; supersedes?: string } | { action: 'reject'; reason?: string },
    ) =>
      a.action === 'accept'
        ? api.acceptDecision(key, adr, d!.version, a.supersedes)
        : api.rejectDecision(key, adr, d!.version, a.reason),
    onSuccess: async (v) => {
      setRejecting(false);
      setReason('');
      setSupersedes('');
      await adopt(v);
    },
  });
  const links = useMutation({
    mutationFn: (l: { specs: string[]; requirements: string[] }) =>
      api.setDecisionLinks(key, adr, l, d!.version),
    onSuccess: async (v) => {
      setEditLinks(null);
      await adopt(v);
    },
  });

  useShortcuts(
    actions.edit && !editing
      ? [{ keys: 'e', label: 'shortcuts.editDecision', run: () => setEditing(true) }]
      : [],
    [actions.edit, editing],
  );

  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorBox error={query.error} onRetry={() => void query.refetch()} />;
  const v = query.data;
  const busy = decide.isPending || links.isPending || save.isPending;
  const reload = async () => {
    decide.reset();
    links.reset();
    save.reset();
    setEditLinks(null);
    await query.refetch();
  };
  const candidates = (accepted.data?.items ?? []).filter((x) => x.key !== v.key);

  return (
    <section>
      <nav className="crumbs" aria-label={t('nav.breadcrumb')}>
        <Link to="/projects">{t('nav.projects')}</Link> /{' '}
        <Link to={`/projects/${encodeURIComponent(key)}`}>{key}</Link> /{' '}
        <Link to={`/projects/${encodeURIComponent(key)}?tab=decisions`}>
          {t('project.tab.decisions')}
        </Link>{' '}
        / <code>{v.key}</code>
      </nav>
      <header className="spec-head">
        <h1>
          <code>{v.key}</code> {v.title} <DecisionStatusBadge status={v.status} />
        </h1>
        <dl className="meta">
          <dt>{t('decision.scope')}</dt>
          <dd>{scopeLabel(v.scope)}</dd>
          <dt>{t('decision.origin')}</dt>
          <dd>
            <OriginText origin={v.origin} />
          </dd>
          <dt>{t('decision.date')}</dt>
          <dd>{formatDate(v.date)}</dd>
          {v.decider && (
            <>
              <dt>{t('decision.decider')}</dt>
              <dd>
                {v.decider}
                {v.decidedAt && ` · ${formatDate(v.decidedAt)}`}
              </dd>
            </>
          )}
          {v.supersedes && (
            <>
              <dt>{t('decision.supersedes')}</dt>
              <dd>
                <Link to={decisionPath(key, v.supersedes)}>{v.supersedes}</Link>
              </dd>
            </>
          )}
          {v.supersededBy && (
            <>
              <dt>{t('decision.supersededBy')}</dt>
              <dd>
                <Link to={decisionPath(key, v.supersededBy)}>{v.supersededBy}</Link>
              </dd>
            </>
          )}
          {v.rejectionReason && (
            <>
              <dt>{t('decision.rejectionReason')}</dt>
              <dd>{v.rejectionReason}</dd>
            </>
          )}
        </dl>
      </header>

      {v.status === 'superseded' && v.supersededBy && (
        <div className="alert warn" role="note">
          {t('decision.supersededNote')}{' '}
          <Link to={decisionPath(key, v.supersededBy)}>{v.supersededBy}</Link>
        </div>
      )}

      <div className="toolbar" role="toolbar" aria-label={t('common.actions')}>
        {actions.edit && !editing && (
          <button type="button" className="primary" onClick={() => setEditing(true)}>
            {t('decision.edit')} <kbd>e</kbd>
          </button>
        )}
        {actions.decide && !editing && (
          <>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                window.confirm(t('decision.confirmAccept', { key: v.key })) &&
                decide.mutate({ action: 'accept' })
              }
            >
              {t('decision.accept')}
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              aria-expanded={rejecting}
              onClick={() => setRejecting((r) => !r)}
            >
              {t('decision.reject')}
            </button>
          </>
        )}
        <a className="button" href={api.decisionExportUrl(key, v.key)} download>
          {t('decision.export')}
        </a>
        <Link className="button" to={historyPath(key, 'decision', decisionObjectId(key, v.key))}>
          {t('history.decision')}
        </Link>
      </div>

      {actions.decide && !editing && candidates.length > 0 && (
        <form
          className="toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            if (
              supersedes &&
              window.confirm(t('decision.confirmSupersede', { key: v.key, old: supersedes }))
            )
              decide.mutate({ action: 'accept', supersedes });
          }}
        >
          <label className="inline">
            {t('decision.acceptSuperseding')}
            <select value={supersedes} onChange={(e) => setSupersedes(e.target.value)} required>
              <option value="">{t('decision.pickSuperseded')}</option>
              {candidates.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.key} – {c.title}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={!supersedes || busy}>
            {t('decision.acceptSupersedingButton')}
          </button>
        </form>
      )}

      {rejecting && (
        <form
          className="card form"
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate({ action: 'reject', reason: reason.trim() || undefined });
          }}
          onKeyDown={(e) => e.key === 'Escape' && setRejecting(false)}
        >
          <label>
            {t('decision.rejectReason')}
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={2000}
              autoFocus
            />
          </label>
          <div className="actions">
            <button type="submit" className="danger" disabled={busy}>
              {t('decision.confirmReject')}
            </button>
            <button type="button" onClick={() => setRejecting(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}

      <ConflictOrError
        error={decide.error ?? links.error}
        message={t('conflict.decision')}
        onReload={() => void reload()}
      />

      {editing ? (
        <Suspense fallback={<Loading />}>
          <DecisionForm
            key={`${v.version}-${formGen}`}
            project={key}
            initial={fromView(v)}
            heading={t('decision.editTitle', { key: v.key })}
            submitLabel={t('common.save')}
            busy={save.isPending}
            onDirty={setDirty}
            status={
              <ConflictOrError
                error={save.error}
                message={t('conflict.decisionEdit')}
                reloadLabel={t('conflict.reloadDiscard')}
                onReload={() =>
                  void reload().then(() => {
                    setDirty(false);
                    setFormGen((g) => g + 1);
                  })
                }
              />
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
        <article className="spec-content">
          <Section title={t('decision.context')} body={v.context} />
          <section className="spec-section">
            <h2>{t('decision.options')}</h2>
            {v.options.length === 0 && <p className="muted empty">{t('common.empty')}</p>}
            {v.options.map((o, i) => (
              <div key={i} className="requirement option">
                <h3>{o.name}</h3>
                <Markdown source={o.description} />
                <div className="pc-cols">
                  <ProCon title={t('decision.pros')} items={o.pros} />
                  <ProCon title={t('decision.cons')} items={o.cons} />
                </div>
              </div>
            ))}
          </section>
          <Section title={t('decision.decision')} body={v.decision} />
          <Section title={t('decision.consequences')} body={v.consequences} />
          <section className="spec-section">
            <div className="section-head">
              <h2>{t('decision.links')}</h2>
              {actions.links && !editLinks && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setEditLinks({ specs: v.specs, requirements: v.requirements })}
                >
                  {t('links.edit')}
                </button>
              )}
            </div>
            {editLinks ? (
              <form
                className="form wide"
                onSubmit={(e) => {
                  e.preventDefault();
                  links.mutate({
                    specs: sortKeys(editLinks.specs),
                    requirements: sortKeys(editLinks.requirements),
                  });
                }}
              >
                <LinkPicker project={key} idPrefix="dl" value={editLinks} onChange={setEditLinks} />
                <div className="actions">
                  <button type="submit" className="primary" disabled={busy}>
                    {t('common.save')}
                  </button>
                  <button type="button" onClick={() => setEditLinks(null)}>
                    {t('common.cancel')}
                  </button>
                </div>
              </form>
            ) : (
              <LinkChips project={key} specs={v.specs} requirements={v.requirements} />
            )}
          </section>
        </article>
      )}
    </section>
  );
}

function Section({ title, body }: { title: string; body: string }) {
  return (
    <section className="spec-section">
      <h2>{title}</h2>
      <Markdown source={body} />
    </section>
  );
}

function ProCon({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h4>{title}</h4>
      {items.length === 0 ? (
        <p className="muted empty">{t('common.empty')}</p>
      ) : (
        <ul>
          {items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
