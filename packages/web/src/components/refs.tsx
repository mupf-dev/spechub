import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { DecisionSummary, RequirementState, TaskSummary } from '../api/types';
import { formatDate, t } from '../i18n';
import {
  chipModel,
  firstLine,
  limitList,
  plainExcerpt,
  refKindOf,
  refPath,
  requirementOfCriterion,
  type RefChipInput,
  type RefKind,
} from '../lib/refs';
import { compareKeys } from '../lib/decision';
import { priorityLabel, scopeLabel } from './common';

/**
 * RefChip and peek card (UX P1.1): `[ADR-15 · Stale-Regeln ✓]`. The chip is a link (Enter
 * follows); hover (400 ms) or keyboard focus (600 ms) shows a peek with the first lines of
 * the target, loaded lazily with the page caches; Esc hides it.
 */
export function RefChip({
  project,
  refKey,
  kind,
  title,
  status,
  state,
  revision,
  supersededBy,
  excerpt,
  spec,
  noLink,
  peek = true,
  className,
  tabIndex,
}: Partial<RefChipInput> & {
  project: string;
  refKey: string;
  /** Already known excerpt (decision summaries); the peek shows it without a request. */
  excerpt?: string;
  /** Spec of a REQ/AC key when it is not derivable from the key. */
  spec?: string | null;
  /** Render as plain chip (the subject of a panel). */
  noLink?: boolean;
  peek?: boolean;
  className?: string;
  /** Roving focus in composite widgets (task board). */
  tabIndex?: number;
}) {
  const k = kind ?? refKindOf(refKey) ?? 'spec';
  const m = chipModel({ kind: k, refKey, title, status, state, revision, supersededBy });
  const peekId = useId();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = (ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(true), ms);
  };
  const hide = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const body = (
    <>
      <code className={m.struck ? 'ref-key struck' : 'ref-key'}>{refKey}</code>
      {m.shortTitle && <span className="ref-title">{m.shortTitle}</span>}
      {m.glyph && (
        <span className="ref-glyph" aria-hidden="true">
          {m.glyph}
        </span>
      )}
      {supersededBy && <span className="ref-succ">→ {supersededBy}</span>}
      {(state === 'removed' || state === 'draft_only') && (
        <span className="ref-state">{m.statusTexts[m.statusTexts.length - 1]}</span>
      )}
      {state === 'stale' && <span className="ref-dot" aria-hidden="true" />}
    </>
  );
  const path = noLink
    ? null
    : refPath(project, refKey, { spec, removed: state === 'removed' && k !== 'adr' });
  const common = {
    className: `${m.className}${className ? ` ${className}` : ''}`,
    'aria-label': m.ariaLabel,
    'aria-describedby': open ? peekId : undefined,
    onMouseEnter: peek ? () => show(400) : undefined,
    onMouseLeave: peek ? hide : undefined,
    onFocus: peek ? () => show(600) : undefined,
    onBlur: peek ? hide : undefined,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        e.stopPropagation();
        hide();
      }
    },
  };
  return (
    <span className="ref-wrap">
      {path ? (
        <Link to={path} {...common} tabIndex={tabIndex}>
          {body}
        </Link>
      ) : (
        <span {...common} tabIndex={peek && !noLink ? 0 : undefined}>
          {body}
        </span>
      )}
      {open && (
        <PeekCard
          id={peekId}
          project={project}
          kind={k}
          refKey={refKey}
          title={title ?? null}
          statusTexts={m.statusTexts}
          excerpt={excerpt}
        />
      )}
    </span>
  );
}

/** Peek card (role tooltip); flips above the chip when there is no room below. */
function PeekCard({
  id,
  project,
  kind,
  refKey,
  title,
  statusTexts,
  excerpt,
}: {
  id: string;
  project: string;
  kind: RefKind;
  refKey: string;
  title: string | null;
  statusTexts: string[];
  excerpt?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ above: boolean; shift: number }>({ above: false, shift: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const above = r.bottom > window.innerHeight - 8 && r.top - r.height - 40 > 0;
    const overflow = r.right - (window.innerWidth - 8);
    setPlace({ above, shift: overflow > 0 ? -overflow : r.left < 8 ? 8 - r.left : 0 });
  }, []);
  return (
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className={`peek card${place.above ? ' above' : ''}`}
      style={place.shift ? { transform: `translateX(${place.shift}px)` } : undefined}
    >
      <PeekBody
        project={project}
        kind={kind}
        refKey={refKey}
        title={title}
        statusTexts={statusTexts}
        excerpt={excerpt}
      />
    </div>
  );
}

function PeekHead({ refKey, title }: { refKey: string; title: string | null | undefined }) {
  return (
    <div className="peek-head">
      <code>{refKey}</code> {title && <strong>{firstLine(title)}</strong>}
    </div>
  );
}

function PeekBody({
  project,
  kind,
  refKey,
  title,
  statusTexts,
  excerpt,
}: {
  project: string;
  kind: RefKind;
  refKey: string;
  title: string | null;
  statusTexts: string[];
  excerpt?: string;
}) {
  const req = kind === 'ac' ? requirementOfCriterion(refKey) : kind === 'req' ? refKey : null;
  const decision = useQuery({
    queryKey: ['decision', project, refKey],
    queryFn: () => api.decision(project, refKey),
    enabled: kind === 'adr',
    staleTime: 30_000,
  });
  const reqTrace = useQuery({
    queryKey: ['reqTrace', project, req],
    queryFn: () => api.requirementTrace(project, req!),
    enabled: !!req,
    staleTime: 30_000,
  });
  const task = useQuery({
    queryKey: ['task', project, refKey],
    queryFn: () => api.task(project, refKey),
    enabled: kind === 'task',
    staleTime: 30_000,
  });
  const q = kind === 'adr' ? decision : req ? reqTrace : kind === 'task' ? task : null;
  const status = statusTexts.length > 0 && <p className="peek-status">{statusTexts.join(' · ')}</p>;
  const footer = (
    <p className="peek-foot muted small">
      {t('ref.peek.open')} <kbd>↵</kbd>
    </p>
  );
  if (q?.isError)
    return (
      <>
        <PeekHead refKey={refKey} title={title} />
        <p className="muted small">{t('ref.notFound', { key: refKey })}</p>
      </>
    );

  if (kind === 'adr') {
    const d = decision.data;
    const text = excerpt ?? (d ? plainExcerpt(d.decision) : '');
    return (
      <>
        <PeekHead refKey={refKey} title={d?.title ?? title} />
        <p className="peek-status">
          {[
            ...statusTexts,
            d && scopeLabel(d.scope),
            d?.decider && `${d.decider} · ${formatDate(d.decidedAt ?? d.date)}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {text ? (
          <p className="peek-text">{text}</p>
        ) : (
          !d && <p className="muted small">{t('ref.loading')}</p>
        )}
        {footer}
      </>
    );
  }
  if (req) {
    const r = reqTrace.data;
    const ac = kind === 'ac' ? r?.criteria.find((c) => c.key === refKey) : undefined;
    return (
      <>
        <PeekHead refKey={refKey} title={null} />
        {status}
        {!r && <p className="muted small">{t('ref.loading')}</p>}
        {r && kind === 'req' && (
          <>
            <p className="peek-status">
              {priorityLabel(r.priority)} ·{' '}
              {t('ref.counts', {
                c: r.criteria.length,
                d: r.decisions.length,
                t: (r.tasks ?? []).length,
              })}
            </p>
            <p className="peek-text clamp3">{r.text}</p>
          </>
        )}
        {r && kind === 'ac' && (
          <>
            <p className="peek-text clamp3">{ac?.text ?? title ?? ''}</p>
            <p className="small">
              <code>{r.key}</code> {firstLine(r.text)}
            </p>
          </>
        )}
        {footer}
      </>
    );
  }
  if (kind === 'task') {
    const x = task.data;
    return (
      <>
        <PeekHead refKey={refKey} title={x?.title ?? title} />
        {status}
        {!x && <p className="muted small">{t('ref.loading')}</p>}
        {x && (
          <p className="peek-status">
            {[
              x.assignee?.label ?? t('task.unassigned'),
              t('task.evidenceCount', { n: x.evidence.length }),
              x.plan,
            ].join(' · ')}
          </p>
        )}
        {footer}
      </>
    );
  }
  return (
    <>
      <PeekHead refKey={refKey} title={title} />
      {status}
      {footer}
    </>
  );
}

/** Chips for decision summaries (key, title, status). */
export function DecisionChips({
  project,
  items,
  empty,
}: {
  project: string;
  items: DecisionSummary[];
  empty?: ReactNode;
}) {
  if (!items.length) return <>{empty ?? null}</>;
  return (
    <span className="chips">
      {items.map((d) => (
        <RefChip
          key={d.key}
          project={project}
          refKey={d.key}
          kind="adr"
          title={d.title}
          status={d.status}
          excerpt={d.excerpt}
        />
      ))}
    </span>
  );
}

/**
 * Chips for task keys; title and status come from `tasks` (e.g. `tasks?spec=`) when known.
 * At most `limit` chips, then „+n“.
 */
export function TaskChips({
  project,
  keys,
  tasks,
  limit,
}: {
  project: string;
  keys: string[];
  tasks?: Map<string, Pick<TaskSummary, 'title' | 'status' | 'stale'>>;
  limit?: number;
}) {
  if (!keys.length) return null;
  const sorted = [...keys].sort(compareKeys);
  const { shown, more } = limit ? limitList(sorted, limit) : { shown: sorted, more: 0 };
  return (
    <span className="chips">
      {shown.map((k) => {
        const x = tasks?.get(k);
        return (
          <RefChip
            key={k}
            project={project}
            refKey={k}
            kind="task"
            title={x?.title}
            status={x?.status}
            state={x?.stale ? 'stale' : null}
          />
        );
      })}
      {more > 0 && <span className="muted small">{t('decision.more', { n: more })}</span>}
    </span>
  );
}

/** A requirement chip with optional state (removed/draft only) from a revision. */
export function ReqChip({
  project,
  refKey,
  title,
  state,
  revision,
  spec,
}: {
  project: string;
  refKey: string;
  title?: string | null;
  state?: RequirementState | null;
  revision?: number | null;
  spec?: string | null;
}) {
  return (
    <RefChip
      project={project}
      refKey={refKey}
      title={title}
      state={state === 'current' ? null : state}
      revision={revision}
      spec={spec}
    />
  );
}
