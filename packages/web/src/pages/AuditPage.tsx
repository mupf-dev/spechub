import { useState } from 'react';
import { useParams } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { AuditFilter } from '../api/types';
import { AuditTable } from '../components/audit';
import { ErrorBox, Loading } from '../components/common';
import { Crumbs } from '../components/page';
import { t } from '../i18n';
import { localToIso } from '../lib/audit';
import { isMaintainerRole } from '../lib/review';

/** Object types written by core (phases 1–3); free text is allowed as well. */
const OBJECT_TYPES = [
  'project',
  'project_member',
  'spec',
  'spec_revision',
  'decision',
  'external_ref',
  'review',
  'comment',
  'comment_thread',
  'question',
];

type FormState = {
  actorKind: '' | 'human' | 'agent';
  action: string;
  objectType: string;
  from: string;
  to: string;
};
const EMPTY: FormState = { actorKind: '', action: '', objectType: '', from: '', to: '' };

const toFilter = (f: FormState): AuditFilter => ({
  actorKind: f.actorKind,
  action: f.action,
  objectType: f.objectType,
  from: localToIso(f.from),
  to: localToIso(f.to),
});

/** Project-wide audit log (REQ-1.18): filters, cursor paging, CSV/JSON export, chain check. */
export function AuditPage() {
  const { key = '' } = useParams();
  const project = useQuery({ queryKey: ['project', key], queryFn: () => api.project(key) });
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  const [form, setForm] = useState<FormState>(EMPTY);
  const [filter, setFilter] = useState<AuditFilter>({});
  const admin = !!me.data?.isWorkspaceAdmin;
  const allowed = admin || isMaintainerRole(project.data?.myRole);

  const audit = useInfiniteQuery({
    queryKey: ['audit', key, filter],
    queryFn: ({ pageParam }) => api.audit(key, filter, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: project.isSuccess && allowed,
  });
  const verify = useMutation({ mutationFn: api.verifyAudit });
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    setForm((f) => ({ ...f, [k]: v }));
  const entries = audit.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className="detail-page audit-page">
      <Crumbs
        items={[
          { label: t('nav.projects'), to: '/projects' },
          { label: key, to: `/projects/${encodeURIComponent(key)}` },
          { label: t('audit.title') },
        ]}
      />
      <div className="page-head">
        <h1 className="page-title">{t('audit.title')}</h1>
        <div className="actions">
          <a className="button" href={api.auditExportUrl(key, filter, 'csv')} download>
            {t('audit.exportCsv')}
          </a>
          <a className="button" href={api.auditExportUrl(key, filter, 'json')} download>
            {t('audit.exportJson')}
          </a>
          {admin && (
            <button type="button" disabled={verify.isPending} onClick={() => verify.mutate()}>
              {t('audit.verify')}
            </button>
          )}
        </div>
      </div>
      {verify.data && (
        <div className={`alert ${verify.data.ok ? 'ok-box' : 'error'}`} role="status">
          {verify.data.ok
            ? t('audit.verifyOk', { n: verify.data.checked })
            : t('audit.verifyBroken', {
                id: verify.data.firstBrokenId ?? '–',
                n: verify.data.checked,
              })}
        </div>
      )}
      <ErrorBox error={verify.error} />
      {project.isPending && <Loading />}
      <ErrorBox error={project.error} />
      {project.isSuccess && !allowed && <p className="alert warn">{t('audit.maintainerOnly')}</p>}

      <form
        className="toolbar audit-filter"
        aria-label={t('audit.filter')}
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(toFilter(form));
        }}
      >
        <label className="inline">
          {t('audit.actorKind')}
          <select
            value={form.actorKind}
            onChange={(e) => set('actorKind', e.target.value as FormState['actorKind'])}
          >
            <option value="">{t('audit.anyActor')}</option>
            <option value="human">{t('actor.human')}</option>
            <option value="agent">{t('actor.agent')}</option>
          </select>
        </label>
        <label className="inline">
          {t('audit.action')}
          <input
            className="short"
            value={form.action}
            onChange={(e) => set('action', e.target.value)}
            placeholder={t('audit.actionHint')}
          />
        </label>
        <label className="inline">
          {t('audit.objectType')}
          <input
            className="short"
            list="audit-object-types"
            value={form.objectType}
            onChange={(e) => set('objectType', e.target.value)}
          />
          <datalist id="audit-object-types">
            {OBJECT_TYPES.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
        </label>
        <label className="inline">
          {t('audit.from')}
          <input
            type="datetime-local"
            value={form.from}
            onChange={(e) => set('from', e.target.value)}
          />
        </label>
        <label className="inline">
          {t('audit.to')}
          <input
            type="datetime-local"
            value={form.to}
            onChange={(e) => set('to', e.target.value)}
          />
        </label>
        <button type="submit" className="primary">
          {t('audit.apply')}
        </button>
        <button
          type="button"
          onClick={() => {
            setForm(EMPTY);
            setFilter({});
          }}
        >
          {t('audit.reset')}
        </button>
      </form>

      {audit.isPending && audit.fetchStatus !== 'idle' && <Loading />}
      <ErrorBox error={audit.error} onRetry={() => void audit.refetch()} />
      {audit.isSuccess && entries.length === 0 && <p className="muted">{t('audit.none')}</p>}
      {entries.length > 0 && <AuditTable project={key} entries={entries} showObject />}
      {audit.hasNextPage && (
        <button
          type="button"
          disabled={audit.isFetchingNextPage}
          onClick={() => void audit.fetchNextPage()}
        >
          {t('audit.more')}
        </button>
      )}
    </section>
  );
}
