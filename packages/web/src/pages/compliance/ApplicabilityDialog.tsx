import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { complianceApi } from '../../api/compliance';
import type {
  ApplicabilityProposalView,
  ApplicabilityScope,
  ApplicabilityStatus,
  ApplicabilityView,
  ProjectControlInfo,
} from '../../api/compliance-types';
import { ErrorBox, Loading, Markdown, priorityLabel } from '../../components/common';
import { Dialog } from '../../components/Dialog';
import { TextDiff } from '../../components/diff';
import { RefChip } from '../../components/refs';
import { useToast } from '../../components/toast';
import { formatDate, t } from '../../i18n';
import { catalogPath } from '../../lib/catalogs';
import {
  deadlineWindow,
  deviationApproveBlock,
  emptyForm,
  formFrom,
  formFromInput,
  inputFromForm,
  missingApprovals,
  requirementOptions,
  serverFieldErrors,
  staleRows,
  validateApplicability,
  type ApplicabilityField,
  type ApplicabilityForm,
  type FieldErrors,
} from '../../lib/compliance';
import { complianceKey, type ComplianceCtx } from './context';
import {
  ApplicabilitySummary,
  applicabilityLabel,
  CoverageBadge,
  DeadlineBadge,
  DeviationStateBadge,
  FieldErrorLine,
  missingApprovalText,
  StaleMark,
} from './parts';

const STATUSES: ApplicabilityStatus[] = ['applicable', 'not_applicable', 'deviation'];

/**
 * Decision of one subscribed control (REQ-2.4, 2.6, 2.12, 2.13): control text, stale banner
 * with the control diff and "bestätigen", deviation approval, open proposals and the editor
 * (maintainer+ save; contributors send a proposal; readers see the decision).
 */
export function ApplicabilityDialog({
  ctx,
  catalog,
  control,
  onClose,
}: {
  ctx: ComplianceCtx;
  catalog: string;
  control: string;
  onClose: () => void;
}) {
  const view = useQuery({
    queryKey: [...complianceKey(ctx.key), 'control', catalog, control],
    queryFn: () => complianceApi.control(ctx.key, catalog, control),
  });
  const v = view.data;
  const info = v?.project;
  const c = v?.control;
  return (
    <Dialog
      title={c ? `${catalog} ${c.label ?? c.id} – ${c.title}` : `${catalog} ${control}`}
      onClose={onClose}
      className="wide-dialog applicability-dialog"
    >
      {view.isPending && <Loading />}
      <ErrorBox error={view.error} onRetry={() => void view.refetch()} />
      {v && c && (
        <div className="appl-body">
          <div className="meta-row">
            {info && <CoverageBadge status={info.status} />}
            {info?.stale && <StaleMark />}
            <span className="muted small">
              {t('compliance.dialog.revision', { catalog, n: v.revision })}
            </span>
            <Link
              className="small"
              to={catalogPath(catalog, { revision: v.revision, control: c.id })}
            >
              {t('compliance.dialog.inCatalog')}
            </Link>
          </div>
          {info && !info.subscribed && (
            <p className="alert warn small" role="note">
              {t('compliance.dialog.notSubscribed')}
            </p>
          )}
          <section className="control-text" aria-label={t('catalog.control.statement')}>
            {c.statement ? (
              <Markdown source={c.statement} />
            ) : (
              <p className="muted">{t('compliance.dialog.noText')}</p>
            )}
            {c.guidance && (
              <details>
                <summary>{t('catalog.control.guidance')}</summary>
                <Markdown source={c.guidance} />
              </details>
            )}
          </section>
          {info?.applicability?.stale && <StaleBanner ctx={ctx} a={info.applicability} />}
          {info?.applicability?.deviation && <DeviationBox ctx={ctx} a={info.applicability} />}
          {info && info.proposals.length > 0 && (
            <ProposalList ctx={ctx} proposals={info.proposals} />
          )}
          {info && info.tasks.length > 0 && (
            <p className="small">
              {t('compliance.dialog.tasks')}{' '}
              {info.tasks.map((k) => (
                <RefChip key={k} project={ctx.key} refKey={k} kind="task" />
              ))}
            </p>
          )}
          {info && <Editor ctx={ctx} catalog={catalog} control={c.id} info={info} />}
        </div>
      )}
      <div className="actions">
        <button type="button" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    </Dialog>
  );
}

function StaleBanner({ ctx, a }: { ctx: ComplianceCtx; a: ApplicabilityView }) {
  const toast = useToast();
  const confirm = useMutation({
    mutationFn: () => complianceApi.confirm(ctx.key, a),
    onSuccess: async () => {
      toast(t('compliance.stale.confirmed'));
      await ctx.refresh();
    },
  });
  const rows = staleRows(a.staleChanges);
  return (
    <div className="alert stale-banner" role="note">
      <strong>{t('compliance.stale.title')}</strong>
      <p className="small">{t('compliance.stale.help', { date: formatDate(a.staleSince) })}</p>
      {rows.length === 0 && <p className="muted small">{t('stale.noDetails')}</p>}
      {rows.map((r) => (
        <div key={`${r.kind}:${r.key}`} className={`diff-block change-${r.change} stale-row`}>
          <h4>
            <code>
              {r.kind === 'control' && r.change === 'renamed' && r.previousId
                ? `${r.previousId} → ${r.key}`
                : r.key}
            </code>{' '}
            <span className={`badge change-${r.change}`}>
              {t(`compliance.change.${r.change}` as const)}
            </span>{' '}
            <span className="muted small">
              r{r.from} → r{r.to}
            </span>
          </h4>
          {r.kind === 'control' && r.titleBefore !== r.titleAfter && (
            <p className="small">
              <del>{r.titleBefore}</del> {r.titleAfter && <ins>{r.titleAfter}</ins>}
            </p>
          )}
          {r.before !== r.after && <TextDiff before={r.before} after={r.after} />}
        </div>
      ))}
      {ctx.rights.manage ? (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={confirm.isPending}
            onClick={() => confirm.mutate()}
          >
            {t('compliance.stale.confirm')}
          </button>
          <span className="muted small">{t('compliance.stale.orChange')}</span>
        </div>
      ) : (
        <p className="muted small">{t('compliance.stale.maintainerOnly')}</p>
      )}
      <ErrorBox error={confirm.error} />
    </div>
  );
}

function DeviationBox({ ctx, a }: { ctx: ComplianceCtx; a: ApplicabilityView }) {
  const toast = useToast();
  const d = a.deviation!;
  const block = deviationApproveBlock(d, ctx.approver);
  const missing = missingApprovals(d, ctx.approver.setting, ctx.approver.solo);
  const approve = useMutation({
    mutationFn: () => complianceApi.approveDeviation(ctx.key, a),
    onSuccess: async (r) => {
      toast(
        r.deviation?.state === 'approved'
          ? t('compliance.dev.approved')
          : t('compliance.dev.approvalAdded'),
      );
      await ctx.refresh();
    },
  });
  return (
    <section className="card deviation-box" aria-labelledby="dev-title">
      <h3 id="dev-title">
        {t('compliance.dev.title')} <DeviationStateBadge state={d.state} />{' '}
        <DeadlineBadge deviation={d} today={ctx.today} reminderDays={ctx.reminderDays} />
      </h3>
      <dl className="dev-facts">
        <dt>{t('compliance.field.owner')}</dt>
        <dd>{d.owner.label}</dd>
        <dt>{t('compliance.field.deadline')}</dt>
        <dd>{d.deadline}</dd>
        {d.followUpTask && (
          <>
            <dt>{t('compliance.field.followUpTask')}</dt>
            <dd>
              <RefChip project={ctx.key} refKey={d.followUpTask} kind="task" />
            </dd>
          </>
        )}
        <dt>{t('compliance.dev.approvals')}</dt>
        <dd>
          {d.approvals.length === 0
            ? t('compliance.dev.noApprovals')
            : d.approvals
                .map((x) =>
                  t('compliance.dev.approvalBy', {
                    who: x.label,
                    roles: x.roles.map((r) => t(`compliance.role.${r}` as const)).join(', '),
                    date: formatDate(x.at),
                  }),
                )
                .join('; ')}
        </dd>
      </dl>
      {missing.length > 0 && (
        <p className="small">
          {t('compliance.dev.missing', { who: missingApprovalText(missing) })}
        </p>
      )}
      {d.state === 'overdue' && (
        <p className="alert error small">{t('compliance.dev.overdueHelp')}</p>
      )}
      {d.state === 'proposed' &&
        (block === null ? (
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={approve.isPending}
              onClick={() => approve.mutate()}
            >
              {t('compliance.dev.approve')}
            </button>
          </div>
        ) : (
          <p className="muted small">{t(`compliance.dev.block.${block}` as const)}</p>
        ))}
      <ErrorBox error={approve.error} />
    </section>
  );
}

function ProposalList({
  ctx,
  proposals,
}: {
  ctx: ComplianceCtx;
  proposals: ApplicabilityProposalView[];
}) {
  return (
    <section className="proposal-list" aria-labelledby="prop-title">
      <h3 id="prop-title">{t('compliance.prop.titleControl', { n: proposals.length })}</h3>
      <ul className="plain">
        {proposals.map((p) => (
          <ProposalItem key={p.id} ctx={ctx} p={p} />
        ))}
      </ul>
    </section>
  );
}

/** One open proposal with accept / reject (maintainer+). Shared with the inbox. */
export function ProposalItem({
  ctx,
  p,
  head,
}: {
  ctx: ComplianceCtx;
  p: ApplicabilityProposalView;
  head?: ReactNode;
}) {
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const owner = ctx.members.find((m) => m.userId === p.proposed.deviation?.owner);
  const accept = useMutation({
    mutationFn: () => complianceApi.acceptProposal(ctx.key, p.id),
    onSuccess: async () => {
      toast(t('compliance.prop.accepted'));
      await ctx.refresh();
    },
  });
  const reject = useMutation({
    mutationFn: () => complianceApi.rejectProposal(ctx.key, p.id, reason.trim()),
    onSuccess: async () => {
      toast(t('compliance.prop.rejected'));
      setRejecting(false);
      await ctx.refresh();
    },
  });
  return (
    <li className="card proposal">
      {head}
      <p>
        <ApplicabilitySummary input={p.proposed} ownerLabel={owner?.displayName} />
      </p>
      {p.proposed.justification && (
        <p className="small">
          <span className="muted">{t('compliance.field.justification')}:</span>{' '}
          {p.proposed.justification}
        </p>
      )}
      {p.note && (
        <blockquote className="quote small" aria-label={t('compliance.prop.note')}>
          {p.note}
        </blockquote>
      )}
      <p className="muted small">
        {t('compliance.prop.by', {
          who: p.proposedBy,
          kind: t(p.proposedByKind === 'agent' ? 'compliance.prop.agent' : 'compliance.prop.human'),
          date: formatDate(p.createdAt),
        })}
      </p>
      {ctx.rights.manage && !rejecting && (
        <div className="actions">
          <button
            type="button"
            className="primary small"
            disabled={accept.isPending}
            onClick={() => accept.mutate()}
          >
            {t('compliance.prop.accept')}
          </button>
          <button type="button" className="small" onClick={() => setRejecting(true)}>
            {t('compliance.prop.reject')}
          </button>
        </div>
      )}
      {rejecting && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) reject.mutate();
          }}
        >
          <label>
            {t('compliance.prop.reason')}
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              required
              maxLength={5000}
              autoFocus
            />
          </label>
          <div className="actions">
            <button
              type="submit"
              className="danger small"
              disabled={!reason.trim() || reject.isPending}
            >
              {t('compliance.prop.rejectConfirm')}
            </button>
            <button type="button" className="small" onClick={() => setRejecting(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      <ErrorBox error={accept.error ?? reject.error} />
    </li>
  );
}

/** The decision editor; read-only summary for readers. */
function Editor({
  ctx,
  catalog,
  control,
  info,
}: {
  ctx: ComplianceCtx;
  catalog: string;
  control: string;
  info: ProjectControlInfo;
}) {
  const toast = useToast();
  const a = info.applicability;
  const canEdit = ctx.rights.manage || ctx.rights.propose;
  const [form, setForm] = useState<ApplicabilityForm>(() => (a ? formFrom(a) : emptyForm()));
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState(!a && canEdit);
  const set = <K extends keyof ApplicabilityForm>(k: K, val: ApplicabilityForm[K]) => {
    setForm((f) => ({ ...f, [k]: val }));
    setErrors(({ [k as ApplicabilityField]: _gone, ...rest }) => rest);
  };
  const save = useMutation({
    mutationFn: (): Promise<unknown> =>
      ctx.rights.manage
        ? complianceApi.setApplicability(ctx.key, catalog, control, inputFromForm(form), a?.version)
        : complianceApi.propose(ctx.key, catalog, control, {
            ...inputFromForm(form),
            ...(note.trim() && { note: note.trim() }),
          }),
    onSuccess: async () => {
      toast(ctx.rights.manage ? t('compliance.edit.saved') : t('compliance.edit.proposed'));
      setEditing(false);
      setNote('');
      await ctx.refresh();
    },
    onError: (e) => {
      const fe = serverFieldErrors(e);
      if (fe) setErrors(fe);
    },
  });
  const conflict = save.error instanceof ApiError && save.error.status === 412;
  const submit = () => {
    const e = validateApplicability(form, ctx.today);
    setErrors(e);
    if (Object.keys(e).length === 0) save.mutate();
  };

  if (!editing) {
    return (
      <section className="appl-current" aria-labelledby="appl-title">
        <h3 id="appl-title">{t('compliance.edit.current')}</h3>
        {a ? (
          <>
            <p>
              <ApplicabilitySummary
                input={{
                  ...a,
                  deviation: a.deviation && { ...a.deviation, owner: a.deviation.owner.userId },
                }}
                ownerLabel={a.deviation?.owner.label}
              />
            </p>
            {a.requirements.length > 0 && (
              <p>
                {a.requirements.map((r) => (
                  <RefChip key={r} project={ctx.key} refKey={r} kind="req" />
                ))}
                {a.decision && <RefChip project={ctx.key} refKey={a.decision} kind="adr" />}
              </p>
            )}
            {a.justification && (
              <div className="small">
                <span className="muted">{t('compliance.field.justification')}</span>
                <Markdown source={a.justification} />
              </div>
            )}
            <p className="muted small">
              {t('compliance.edit.updatedBy', { who: a.updatedBy, date: formatDate(a.updatedAt) })}
            </p>
          </>
        ) : (
          <p className="muted">{t('compliance.edit.none')}</p>
        )}
        {canEdit && (
          <div className="actions">
            <button type="button" onClick={() => setEditing(true)}>
              {ctx.rights.manage
                ? a
                  ? t('compliance.edit.change')
                  : t('compliance.edit.decide')
                : t('compliance.edit.propose')}
            </button>
          </div>
        )}
        {!canEdit && <p className="muted small">{t('compliance.edit.readOnly')}</p>}
      </section>
    );
  }

  return (
    <form
      className="form appl-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3>{ctx.rights.manage ? t('compliance.edit.title') : t('compliance.edit.proposeTitle')}</h3>
      {!ctx.rights.manage && <p className="muted small">{t('compliance.edit.proposeHelp')}</p>}
      <fieldset className="appl-status">
        <legend>{t('compliance.field.status')}</legend>
        {STATUSES.map((s) => (
          <label key={s} className="inline">
            <input
              type="radio"
              name="appl-status"
              value={s}
              checked={form.status === s}
              onChange={() => set('status', s)}
            />
            {applicabilityLabel(s)}
          </label>
        ))}
        <p className="muted small">{t(`compliance.statusHelp.${form.status}` as const)}</p>
        <FieldErrorLine id="err-status" error={errors.status} />
      </fieldset>

      {form.status !== 'not_applicable' && (
        <fieldset className="appl-scope">
          <legend>{t('compliance.field.scope')}</legend>
          {(['requirements', 'project'] as ApplicabilityScope[]).map((s) => (
            <label key={s} className="inline">
              <input
                type="radio"
                name="appl-scope"
                value={s}
                checked={form.scope === s}
                onChange={() => set('scope', s)}
              />
              {t(`compliance.scope.${s}` as const)}
            </label>
          ))}
          <p className="muted small">{t(`compliance.scopeHelp.${form.scope}` as const)}</p>
          <FieldErrorLine id="err-scope" error={errors.scope} />
        </fieldset>
      )}

      {form.status !== 'not_applicable' && (
        <RequirementField
          ctx={ctx}
          value={form.requirements}
          onChange={(r) => set('requirements', r)}
          required={form.status === 'applicable' && form.scope === 'requirements'}
          error={errors.requirements}
        />
      )}

      <label>
        {t('compliance.field.justification')}
        {form.status !== 'applicable' && <span className="req-mark"> *</span>}
        <textarea
          value={form.justification}
          onChange={(e) => set('justification', e.target.value)}
          rows={3}
          maxLength={20000}
          aria-invalid={!!errors.justification}
          aria-describedby={errors.justification ? 'err-justification' : 'help-justification'}
        />
        <span className="muted small" id="help-justification">
          {t(`compliance.justificationHelp.${form.status}` as const)}
        </span>
        <FieldErrorLine id="err-justification" error={errors.justification} />
      </label>

      <DecisionField
        ctx={ctx}
        value={form.decision}
        onChange={(d) => set('decision', d)}
        error={errors.decision}
      />

      {form.status === 'deviation' && (
        <DeviationFields ctx={ctx} form={form} set={set} errors={errors} />
      )}

      {!ctx.rights.manage && (
        <label>
          {t('compliance.prop.note')}
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={5000}
          />
        </label>
      )}

      {conflict ? (
        <p className="alert warn" role="alert">
          {t('compliance.conflict')}
        </p>
      ) : (
        Object.keys(errors).length === 0 && <ErrorBox error={save.error} />
      )}
      {Object.keys(errors).length > 0 && (
        <p className="alert error small" role="alert">
          {t('compliance.error.summary', { n: Object.keys(errors).length })}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={save.isPending}>
          {ctx.rights.manage ? t('common.save') : t('compliance.edit.sendProposal')}
        </button>
        <button
          type="button"
          onClick={() => {
            setForm(a ? formFrom(a) : emptyForm());
            setErrors({});
            save.reset();
            setEditing(false);
          }}
        >
          {t('common.cancel')}
        </button>
        {info.proposals.length > 0 && ctx.rights.manage && (
          <button
            type="button"
            className="ghost"
            onClick={() => setForm(formFromInput(info.proposals[0]!.proposed))}
          >
            {t('compliance.edit.fromProposal')}
          </button>
        )}
      </div>
    </form>
  );
}

/** Requirements of the latest approved revision of every spec (REQ-2.4). */
function RequirementField({
  ctx,
  value,
  onChange,
  required,
  error,
}: {
  ctx: ComplianceCtx;
  value: string[];
  onChange: (v: string[]) => void;
  required: boolean;
  error: FieldErrors['requirements'];
}) {
  const [query, setQuery] = useState('');
  const specs = useQuery({
    queryKey: ['specs', ctx.key, false],
    queryFn: () => api.specs(ctx.key, false),
  });
  const approved = (specs.data?.items ?? []).filter((s) => s.latestApprovedRevision !== null);
  const views = useQueries({
    queries: approved.map((s) => ({
      queryKey: ['spec', ctx.key, s.key, 'approved'],
      queryFn: () => api.spec(ctx.key, s.key, 'approved'),
      staleTime: 60_000,
    })),
  });
  const loaded = views.every((q) => q.data);
  const options = requirementOptions(views.flatMap((q) => (q.data ? [q.data] : [])));
  const known = new Set(options.map((o) => o.key));
  const unknown = value.filter((k) => loaded && !known.has(k));
  const q = query.trim().toLowerCase();
  const shown = q
    ? options.filter(
        (o) =>
          o.key.toLowerCase().includes(q) ||
          o.text.toLowerCase().includes(q) ||
          value.includes(o.key),
      )
    : options;
  const toggle = (k: string) =>
    onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k]);
  return (
    <fieldset
      className="appl-reqs"
      aria-invalid={!!error}
      aria-describedby={error ? 'err-requirements' : undefined}
    >
      <legend>
        {t('compliance.field.requirements')}
        {required && <span className="req-mark"> *</span>}
      </legend>
      {(specs.isPending || !loaded) && <Loading />}
      <ErrorBox error={specs.error ?? views.find((x) => x.error)?.error} />
      {specs.data && loaded && options.length === 0 && (
        <p className="muted small">{t('compliance.field.noRequirements')}</p>
      )}
      {options.length > 8 && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('compliance.field.filterRequirements')}
          aria-label={t('compliance.field.filterRequirements')}
        />
      )}
      <div className="req-options">
        {shown.map((o) => (
          <label key={o.key} className="inline req-option">
            <input type="checkbox" checked={value.includes(o.key)} onChange={() => toggle(o.key)} />
            <code>{o.key}</code>
            <span className={`badge prio-${o.priority}`}>{priorityLabel(o.priority)}</span>
            <span className="clip">{o.text}</span>
          </label>
        ))}
      </div>
      {unknown.length > 0 && (
        <p className="alert warn small" role="note">
          {t('compliance.field.unknownRequirements', { keys: unknown.join(', ') })}{' '}
          <button
            type="button"
            className="ghost small"
            onClick={() => onChange(value.filter((k) => known.has(k)))}
          >
            {t('compliance.field.dropUnknown')}
          </button>
        </p>
      )}
      <FieldErrorLine id="err-requirements" error={error} />
    </fieldset>
  );
}

function DecisionField({
  ctx,
  value,
  onChange,
  error,
}: {
  ctx: ComplianceCtx;
  value: string;
  onChange: (v: string) => void;
  error: FieldErrors['decision'];
}) {
  const decisions = useQuery({
    queryKey: ['decisions', ctx.key, {}],
    queryFn: () => api.decisions(ctx.key),
  });
  const items = (decisions.data?.items ?? []).filter(
    (d) => d.status === 'accepted' || d.status === 'proposed' || d.key === value,
  );
  return (
    <label>
      {t('compliance.field.decision')}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        aria-describedby={error ? 'err-decision' : undefined}
      >
        <option value="">{t('compliance.field.noDecision')}</option>
        {value && !items.some((d) => d.key === value) && <option value={value}>{value}</option>}
        {items.map((d) => (
          <option key={d.key} value={d.key}>
            {d.key} – {d.title}
          </option>
        ))}
      </select>
      <ErrorBox error={decisions.error} />
      <FieldErrorLine id="err-decision" error={error} />
    </label>
  );
}

function DeviationFields({
  ctx,
  form,
  set,
  errors,
}: {
  ctx: ComplianceCtx;
  form: ApplicabilityForm;
  set: <K extends keyof ApplicabilityForm>(k: K, v: ApplicabilityForm[K]) => void;
  errors: FieldErrors;
}) {
  const win = deadlineWindow(ctx.today);
  const tasks = useQuery({
    queryKey: ['tasks', ctx.key, {}],
    queryFn: () => api.tasks(ctx.key),
  });
  return (
    <fieldset className="appl-deviation">
      <legend>{t('compliance.dev.title')}</legend>
      <p className="muted small">
        {t(`compliance.dev.approvalNote.${ctx.approver.setting}` as const)}
        {ctx.approver.solo && ` ${t('compliance.dev.soloNote')}`}
      </p>
      <label>
        {t('compliance.field.owner')}
        <span className="req-mark"> *</span>
        <select
          value={form.owner}
          onChange={(e) => set('owner', e.target.value)}
          aria-invalid={!!errors.owner}
          aria-describedby={errors.owner ? 'err-owner' : undefined}
        >
          <option value="">{t('compliance.field.pickOwner')}</option>
          {ctx.members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.displayName}
            </option>
          ))}
        </select>
        <FieldErrorLine id="err-owner" error={errors.owner} />
      </label>
      <label>
        {t('compliance.field.deadline')}
        <span className="req-mark"> *</span>
        <input
          type="date"
          value={form.deadline}
          min={win.min}
          max={win.max}
          onChange={(e) => set('deadline', e.target.value)}
          aria-invalid={!!errors.deadline}
          aria-describedby={errors.deadline ? 'err-deadline' : 'help-deadline'}
        />
        <span className="muted small" id="help-deadline">
          {t('compliance.field.deadlineHelp', { max: win.max })}
        </span>
        <FieldErrorLine id="err-deadline" error={errors.deadline} />
      </label>
      <label>
        {t('compliance.field.followUpTask')}
        <select
          value={form.followUpTask}
          onChange={(e) => set('followUpTask', e.target.value)}
          aria-invalid={!!errors.followUpTask}
          aria-describedby={errors.followUpTask ? 'err-followUpTask' : undefined}
        >
          <option value="">{t('compliance.field.noTask')}</option>
          {form.followUpTask && !(tasks.data ?? []).some((x) => x.key === form.followUpTask) && (
            <option value={form.followUpTask}>{form.followUpTask}</option>
          )}
          {(tasks.data ?? []).map((x) => (
            <option key={x.key} value={x.key}>
              {x.key} – {x.title}
            </option>
          ))}
        </select>
        <ErrorBox error={tasks.error} />
        <FieldErrorLine id="err-followUpTask" error={errors.followUpTask} />
      </label>
    </fieldset>
  );
}
