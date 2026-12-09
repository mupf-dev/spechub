import { lazy, Suspense, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import {
  DECISION_SCOPES,
  DECISION_STATUSES,
  type DecisionFilter,
  type DecisionInput,
  type DecisionScope,
  type DecisionStatus,
  type ProjectView,
} from '../api/types';
import { decisionStatusLabel, ErrorBox, Loading, scopeLabel } from '../components/common';
import { DecisionTable } from '../components/decisions';
import { useShortcuts } from '../components/shortcuts';
import { t } from '../i18n';
import { decisionPath, emptyForm, isRequirementKey, isSpecKey } from '../lib/decision';

// CodeMirror is only needed in the form.
const DecisionForm = lazy(() => import('../components/DecisionForm'));

const canWrite = (p: ProjectView) =>
  p.myRole === 'admin' || p.myRole === 'maintainer' || p.myRole === 'contributor';
const isMaintainer = (p: ProjectView) => p.myRole === 'admin' || p.myRole === 'maintainer';

/**
 * Decisions tab: list with status/scope/spec filters, propose form, ADR import. Prefill via
 * `?tab=decisions&propose=1&spec=SPEC-n&req=REQ-n.m` (links from the spec page).
 */
export function DecisionsTab({ project }: { project: ProjectView }) {
  const key = project.key;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<DecisionFilter>({});
  const proposing = params.get('propose') === '1';
  const prefillSpec = params.get('spec');
  const prefillReq = params.get('req');
  const fileInput = useRef<HTMLInputElement>(null);

  const setProposing = (on: boolean) =>
    setParams(on ? { tab: 'decisions', propose: '1' } : { tab: 'decisions' }, { replace: true });

  const decisions = useQuery({
    queryKey: ['decisions', key, filter],
    queryFn: () => api.decisions(key, filter),
  });
  const specs = useQuery({ queryKey: ['specs', key, false], queryFn: () => api.specs(key, false) });

  const propose = useMutation({
    mutationFn: (input: DecisionInput) => api.proposeDecision(key, input),
    onSuccess: async (d) => {
      qc.setQueryData(['decision', key, d.key], d);
      await qc.invalidateQueries({ queryKey: ['decisions', key] });
      await qc.invalidateQueries({ queryKey: ['specTrace', key] });
      navigate(decisionPath(key, d.key));
    },
  });
  const importMd = useMutation({
    mutationFn: async (file: File) => api.importDecision(key, await file.text()),
    onSuccess: async (d) => {
      await qc.invalidateQueries({ queryKey: ['decisions', key] });
      await qc.invalidateQueries({ queryKey: ['specTrace', key] });
      navigate(decisionPath(key, d.key));
    },
  });

  useShortcuts(
    canWrite(project)
      ? [{ keys: 'n', label: 'shortcuts.newDecision', run: () => setProposing(true) }]
      : [],
    [project.myRole],
  );

  const setF = (patch: Partial<DecisionFilter>) =>
    setFilter((f) => {
      const next = { ...f, ...patch };
      for (const k of Object.keys(next) as (keyof DecisionFilter)[]) if (!next[k]) delete next[k];
      return next;
    });
  const filtered = Object.keys(filter).length > 0;

  return (
    <div>
      <div className="toolbar">
        {canWrite(project) && (
          <button type="button" onClick={() => setProposing(!proposing)} aria-expanded={proposing}>
            {t('decisions.propose')} <kbd>n</kbd>
          </button>
        )}
        {isMaintainer(project) && (
          <>
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={importMd.isPending}
            >
              {t('decisions.import')}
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
      </div>
      <ErrorBox error={importMd.error} />

      {proposing && (
        <Suspense fallback={<Loading />}>
          <DecisionForm
            project={key}
            initial={emptyForm({
              specs: prefillSpec && isSpecKey(prefillSpec) ? [prefillSpec] : [],
              requirements: prefillReq && isRequirementKey(prefillReq) ? [prefillReq] : [],
            })}
            heading={t('decision.new')}
            submitLabel={t('decision.submitPropose')}
            busy={propose.isPending}
            status={<ErrorBox error={propose.error} />}
            onSubmit={(input) => propose.mutate(input)}
            onCancel={() => {
              propose.reset();
              setProposing(false);
            }}
          />
        </Suspense>
      )}

      <form
        className="toolbar filters"
        aria-label={t('decisions.filter')}
        onSubmit={(e) => e.preventDefault()}
      >
        <label className="inline">
          {t('decision.status')}
          <select
            value={filter.status ?? ''}
            onChange={(e) => setF({ status: (e.target.value || undefined) as DecisionStatus })}
          >
            <option value="">{t('decisions.all')}</option>
            {DECISION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {decisionStatusLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          {t('decision.scope')}
          <select
            value={filter.scope ?? ''}
            onChange={(e) => setF({ scope: (e.target.value || undefined) as DecisionScope })}
          >
            <option value="">{t('decisions.all')}</option>
            {DECISION_SCOPES.map((s) => (
              <option key={s} value={s}>
                {scopeLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          {t('decisions.filterSpec')}
          <select
            value={filter.spec ?? ''}
            onChange={(e) => setF({ spec: e.target.value || undefined })}
          >
            <option value="">{t('decisions.all')}</option>
            {(specs.data?.items ?? []).map((s) => (
              <option key={s.key} value={s.key}>
                {s.key} – {s.title}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          {t('decisions.filterRequirement')}
          <input
            className="short"
            placeholder="REQ-1.2"
            defaultValue={filter.requirement ?? ''}
            key={filter.requirement ?? ''}
            onBlur={(e) => setF({ requirement: e.target.value.trim().toUpperCase() || undefined })}
            onKeyDown={(e) => {
              if (e.key === 'Enter')
                setF({ requirement: e.currentTarget.value.trim().toUpperCase() || undefined });
            }}
          />
        </label>
        {filtered && (
          <button type="button" className="ghost" onClick={() => setFilter({})}>
            {t('decisions.resetFilter')}
          </button>
        )}
      </form>

      {decisions.isPending && <Loading />}
      <ErrorBox error={decisions.error} onRetry={() => void decisions.refetch()} />
      {decisions.data &&
        (decisions.data.items.length === 0 ? (
          <p className="muted">{t(filtered ? 'decisions.noneFiltered' : 'decisions.none')}</p>
        ) : (
          <DecisionTable project={key} items={decisions.data.items} />
        ))}
    </div>
  );
}
