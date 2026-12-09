import { useState, type FormEvent, type ReactNode } from 'react';
import type { Requirement, TaskInput, TaskSummary } from '../api/types';
import { t } from '../i18n';
import { sortKeys } from '../lib/decision';
import { missingLinks, type TaskLinks } from '../lib/tasks';
import MarkdownField from './MarkdownField';
import { DependencyPicker, RequirementPicker } from './tasks';

export type TaskFormValue = Required<TaskInput>;

/**
 * Create/edit form of a task: title, description (Markdown with preview), requirement and
 * criterion links from the plan's revision, dependencies on other tasks of the plan.
 * Lazy-loaded (CodeMirror).
 */
export default function TaskForm(p: {
  heading: string;
  initial: TaskFormValue;
  requirements: Requirement[] | undefined;
  candidates: TaskSummary[];
  submitLabel: string;
  busy: boolean;
  status?: ReactNode;
  onSubmit: (v: TaskFormValue) => void;
  onCancel: () => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const [v, setV] = useState<TaskFormValue>(p.initial);
  const update = (fn: (x: TaskFormValue) => TaskFormValue) => {
    setV(fn);
    p.onDirty?.(true);
  };
  const links: TaskLinks = { requirements: v.requirements, criteria: v.criteria };
  const missing = p.requirements ? missingLinks(links, p.requirements) : [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!v.title.trim()) return;
    p.onSubmit({
      ...v,
      title: v.title.trim(),
      requirements: sortKeys(v.requirements),
      criteria: sortKeys(v.criteria),
      dependsOn: sortKeys(v.dependsOn),
    });
  };

  return (
    <form
      className="card form wide"
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') p.onCancel();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(e);
      }}
    >
      <h2>{p.heading}</h2>
      <label>
        {t('task.title')}
        <input
          value={v.title}
          onChange={(e) => update((x) => ({ ...x, title: e.target.value }))}
          required
          maxLength={300}
          autoFocus
        />
      </label>
      <MarkdownField
        label={t('task.description')}
        value={v.description}
        onChange={(d) => update((x) => ({ ...x, description: d }))}
      />
      {p.requirements ? (
        <RequirementPicker
          idPrefix="tf"
          requirements={p.requirements}
          value={links}
          onChange={(l) => update((x) => ({ ...x, ...l }))}
        />
      ) : (
        <p className="muted small">{t('common.loading')}</p>
      )}
      {missing.length > 0 && (
        <div className="alert warn" role="note">
          {t('task.missingLinks', { keys: missing.join(', ') })}{' '}
          <button
            type="button"
            className="small"
            onClick={() =>
              update((x) => ({
                ...x,
                requirements: x.requirements.filter((k) => !missing.includes(k)),
                criteria: x.criteria.filter((k) => !missing.includes(k)),
              }))
            }
          >
            {t('task.unlinkMissing')}
          </button>
        </div>
      )}
      <DependencyPicker
        candidates={p.candidates}
        value={v.dependsOn}
        onChange={(d) => update((x) => ({ ...x, dependsOn: d }))}
      />
      {p.status}
      <div className="actions">
        <button type="submit" className="primary" disabled={p.busy || !v.title.trim()}>
          {p.submitLabel}
        </button>
        <button type="button" onClick={p.onCancel}>
          {t('common.cancel')}
        </button>
        <span className="muted small">{t('task.formHelp')}</span>
      </div>
    </form>
  );
}
