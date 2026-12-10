import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import type {
  Assignee,
  EvidenceType,
  Requirement,
  StaleChange,
  TaskStatus,
  TaskSummary,
} from '../api/types';
import { formatDate, t } from '../i18n';
import {
  boardMove,
  groupByStatus,
  staleRows,
  taskPath,
  toggleCriterionLink,
  toggleRequirementLink,
  type BoardLayout,
  type BoardPos,
  type TaskLinks,
} from '../lib/tasks';
import { ChangeBadge, priorityLabel } from './common';
import { TextDiff } from './diff';
import { RefChip } from './refs';

export const taskStatusLabel = (s: TaskStatus) => t(`taskStatus.${s}` as const);

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return <span className={`badge tstatus-${status}`}>{taskStatusLabel(status)}</span>;
}

export function StaleBadge({ since }: { since?: string | null }) {
  return (
    <span
      className="badge stale st-stale"
      title={since ? t('stale.since', { date: formatDate(since) }) : undefined}
    >
      <span className="badge-glyph" aria-hidden="true">
        !
      </span>
      {t('stale.badge')}
    </span>
  );
}

export function AssigneeText({ assignee }: { assignee: Assignee | null }) {
  if (!assignee) return <span className="muted">{t('task.unassigned')}</span>;
  return (
    <span>
      {assignee.label}
      {assignee.kind === 'agent' && <span className="badge actor-agent">{t('actor.agent')}</span>}
    </span>
  );
}

const EVIDENCE_ICON: Record<EvidenceType, string> = {
  pr: '⇄',
  commit: '●',
  test_run: '✓',
  other: '↗',
};

/** Evidence type with a small glyph; the glyph is decorative, the label is the text. */
export function EvidenceTypeTag({ type }: { type: EvidenceType }) {
  const known = type in EVIDENCE_ICON;
  return (
    <span className={`ev-type ev-${type}`}>
      <span aria-hidden="true" className="ev-icon">
        {known ? EVIDENCE_ICON[type] : '↗'}
      </span>{' '}
      {known ? t(`evidence.type.${type}` as const) : type}
    </span>
  );
}

/**
 * Requirement/criterion keys as reference chips linking to the spec page (Verknüpfungen
 * panel); `removed` keys are struck through and link to the spec's orphan block.
 */
export function TaskLinkChips({
  project,
  spec,
  keys,
  removed,
  revision,
  tabIndex,
}: {
  project: string;
  spec: string;
  keys: string[];
  removed?: Set<string>;
  revision?: number | null;
  tabIndex?: number;
}) {
  if (!keys.length) return <span className="muted">–</span>;
  return (
    <span className="chips">
      {keys.map((k) => (
        <RefChip
          key={k}
          project={project}
          refKey={k}
          spec={spec}
          state={removed?.has(k) ? 'removed' : null}
          revision={revision}
          tabIndex={tabIndex}
        />
      ))}
    </span>
  );
}

/**
 * Tasks grouped by status as columns or as grouped list. Roving focus: one card is tabbable;
 * arrow keys move (columns: ←/→ between columns, ↑/↓ within; list: ↑/↓ through all), Home/End,
 * Enter opens the task (cards are links).
 */
export function TaskBoard({
  project,
  tasks,
  layout,
  spec,
  removed,
  revision,
}: {
  project: string;
  tasks: TaskSummary[];
  layout: BoardLayout;
  /** Spec of the plan (requirement chips). */
  spec?: string;
  /** Requirement keys that the latest approved revision no longer contains. */
  removed?: Set<string>;
  /** Latest approved revision (for the „In r{n} entfernt“ text). */
  revision?: number | null;
}) {
  const groups = groupByStatus(tasks);
  const sizes = groups.map((g) => g.tasks.length);
  const firstCol = sizes.findIndex((n) => n > 0);
  const [pos, setPos] = useState<BoardPos>({ col: Math.max(firstCol, 0), row: 0 });
  const refs = useRef(new Map<string, HTMLAnchorElement>());
  const focusNext = useRef(false);
  // Keep the roving position valid when tasks change.
  const valid = (sizes[pos.col] ?? 0) > pos.row;
  const active: BoardPos = valid ? pos : { col: Math.max(firstCol, 0), row: 0 };

  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    refs.current.get(`${active.col}:${active.row}`)?.focus();
  });

  const onKeyDown = (e: KeyboardEvent<HTMLAnchorElement>, at: BoardPos) => {
    const next = boardMove(sizes, at, e.key, layout);
    if (
      !next &&
      !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
    )
      return;
    e.preventDefault();
    if (next) {
      focusNext.current = true;
      setPos(next);
    }
  };

  return (
    <div
      className={layout === 'columns' ? 'board' : 'board-list'}
      aria-label={t('plan.tasks')}
      role="group"
    >
      {groups.map((g, col) => (
        <section
          key={g.status}
          className={`board-col tcol-${g.status}`}
          aria-labelledby={`col-${g.status}`}
        >
          <h3 id={`col-${g.status}`} className="col-head">
            <span className="col-mark" aria-hidden="true" />
            {taskStatusLabel(g.status)}{' '}
            <span className="col-count">
              <span className="sr-only">(</span>
              {g.tasks.length}
              <span className="sr-only">)</span>
            </span>
          </h3>
          {g.tasks.length === 0 ? (
            <p className="muted empty small">{t('plan.noTasksInStatus')}</p>
          ) : (
            <ul className="plain">
              {g.tasks.map((x, row) => {
                const isActive = active.col === col && active.row === row;
                return (
                  <li key={x.key}>
                    <div className={`task-card tcard-${x.status}${x.stale ? ' is-stale' : ''}`}>
                      <Link
                        ref={(el) => {
                          if (el) refs.current.set(`${col}:${row}`, el);
                          else refs.current.delete(`${col}:${row}`);
                        }}
                        to={taskPath(project, x.key)}
                        className="task-card-link"
                        tabIndex={isActive ? 0 : -1}
                        onFocus={() => setPos({ col, row })}
                        onKeyDown={(e) => onKeyDown(e, { col, row })}
                      >
                        <span className="task-card-head">
                          <code>{x.key}</code>
                          {x.stale && <StaleBadge />}
                          {x.evidenceCount > 0 && (
                            <span
                              className="badge ev-count"
                              title={t('task.evidenceCount', { n: x.evidenceCount })}
                            >
                              ✓ {x.evidenceCount}
                            </span>
                          )}
                        </span>
                        <span className="task-card-title">{x.title}</span>
                      </Link>
                      <span className="task-card-meta muted small">
                        <AssigneeText assignee={x.assignee} />
                        {x.requirements.length > 0 && spec && (
                          <TaskLinkChips
                            project={project}
                            spec={spec}
                            keys={x.requirements}
                            removed={removed}
                            revision={revision}
                            tabIndex={isActive ? 0 : -1}
                          />
                        )}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

/**
 * Requirement/criterion picker over the requirements of one revision: checking a criterion
 * also checks its requirement; unchecking a requirement drops its criteria.
 */
export function RequirementPicker({
  requirements,
  value,
  onChange,
  idPrefix,
}: {
  requirements: Requirement[];
  value: TaskLinks;
  onChange: (v: TaskLinks) => void;
  idPrefix: string;
}) {
  if (!requirements.length) return <p className="muted empty">{t('links.noRequirements')}</p>;
  return (
    <fieldset className="link-options req-picker">
      <legend>{t('task.links')}</legend>
      {requirements.map((r) => (
        <div key={r.key} className="req-option">
          <label className="inline">
            <input
              type="checkbox"
              id={`${idPrefix}-${r.key}`}
              checked={value.requirements.includes(r.key)}
              onChange={() => onChange(toggleRequirementLink(value, r))}
            />
            <code>{r.key}</code>
            <span className={`badge prio-${r.priority}`}>{priorityLabel(r.priority)}</span>
            <span className="clip">{r.text}</span>
          </label>
          {r.criteria.map((c) => (
            <label key={c.key} className="inline crit-option">
              <input
                type="checkbox"
                checked={value.criteria.includes(c.key)}
                onChange={() => onChange(toggleCriterionLink(value, r.key, c.key))}
              />
              <code>{c.key}</code>
              <span className="clip">{c.text}</span>
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  );
}

/** Dependency picker: other tasks of the plan as checkboxes. */
export function DependencyPicker({
  candidates,
  value,
  onChange,
}: {
  candidates: TaskSummary[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <fieldset className="link-options">
      <legend>{t('task.dependsOn')}</legend>
      {candidates.length === 0 && <p className="muted empty small">{t('task.noCandidates')}</p>}
      {candidates.map((c) => (
        <label key={c.key} className="inline">
          <input
            type="checkbox"
            checked={value.includes(c.key)}
            onChange={() =>
              onChange(value.includes(c.key) ? value.filter((k) => k !== c.key) : [...value, c.key])
            }
          />
          <code>{c.key}</code> <span className="clip">{c.title}</span>{' '}
          <TaskStatusBadge status={c.status} />
        </label>
      ))}
    </fieldset>
  );
}

/** A task's stored stale diff (REQ-1.11): per linked key the before/after text. */
export function StaleChangesView({ changes }: { changes: StaleChange[] | null | undefined }) {
  const rows = staleRows(changes);
  if (!rows.length) return <p className="muted small">{t('stale.noDetails')}</p>;
  return (
    <div className="stale-changes">
      {rows.map((r) => (
        <div key={r.key} className={`diff-block change-${r.change} stale-row`}>
          <h4>
            <code>{r.key}</code> <ChangeBadge change={r.change} />
            {r.priorityBefore && r.priorityAfter && r.priorityBefore !== r.priorityAfter && (
              <span className="small">
                {' '}
                <del>{priorityLabel(r.priorityBefore)}</del> →{' '}
                <ins>{priorityLabel(r.priorityAfter)}</ins>
              </span>
            )}
          </h4>
          <TextDiff before={r.before} after={r.after} />
        </div>
      ))}
    </div>
  );
}
