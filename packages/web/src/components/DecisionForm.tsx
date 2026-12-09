import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { DECISION_SCOPES, type DecisionInput, type DecisionScope } from '../api/types';
import { t, type MessageKey } from '../i18n';
import {
  addListItem,
  emptyOption,
  removeListItem,
  removeOption,
  setListItem,
  toDecisionInput,
  updateOption,
  validateForm,
  type DecisionForm as FormState,
  type ListKind,
  type OptionDraft,
} from '../lib/decision';
import { uid } from '../lib/draft';
import { Markdown, scopeLabel } from './common';
import { LinkPicker } from './decisions';
import { MarkdownEditor } from './MarkdownEditor';

type Props = {
  project: string;
  initial: FormState;
  heading: string;
  submitLabel: string;
  busy: boolean;
  /** Error or conflict prompt from the parent's mutation. */
  status?: ReactNode;
  onSubmit: (input: DecisionInput) => void;
  onCancel: () => void;
  /** Reports unsaved changes (e.g. to confirm leaving). */
  onDirty?: (dirty: boolean) => void;
};

/**
 * Propose/edit form for a decision (ADR): title, scope, Markdown sections with preview, option
 * editor with pros/cons lists, spec/requirement links and origin task. Lazy-loaded (CodeMirror).
 */
export default function DecisionForm(p: Props) {
  const [f, setF] = useState<FormState>(p.initial);
  const [errors, setErrors] = useState<MessageKey[]>([]);
  const [preview, setPreview] = useState<Set<string>>(new Set());
  const focusNext = useRef<string | null>(null);
  const onDirty = p.onDirty;

  const update = (fn: (f: FormState) => FormState) => {
    setF(fn);
    onDirty?.(true);
  };
  const setOpt = (id: string, fn: (o: OptionDraft) => OptionDraft) =>
    update((x) => ({ ...x, options: updateOption(x.options, id, fn) }));
  const togglePreview = (id: string) =>
    setPreview((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  useEffect(() => {
    if (focusNext.current) {
      document.getElementById(focusNext.current)?.focus();
      focusNext.current = null;
    }
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const errs = validateForm(f);
    setErrors(errs);
    if (errs.length === 0) p.onSubmit(toDecisionInput(f));
  };

  const mdField = (id: 'context' | 'decision' | 'consequences', label: MessageKey) => (
    <section className="spec-section edit">
      <div className="section-head">
        <h3 id={`df-${id}`}>{t(label)}</h3>
        <PreviewToggle on={preview.has(id)} onToggle={() => togglePreview(id)} />
      </div>
      {preview.has(id) ? (
        <Markdown source={f[id]} />
      ) : (
        <MarkdownEditor
          value={f[id]}
          label={t(label)}
          onChange={(v) => update((x) => ({ ...x, [id]: v }))}
        />
      )}
    </section>
  );

  const list = (o: OptionDraft, n: number, kind: ListKind) => {
    const itemLabel = (i: number) =>
      t(kind === 'pros' ? 'decision.proText' : 'decision.conText', { n: i + 1 });
    return (
      <div className="pc-list">
        <h4>{t(kind === 'pros' ? 'decision.pros' : 'decision.cons')}</h4>
        {o[kind].map((item, i) => (
          <div key={item.uid} className="pc-item">
            <input
              id={`pc-${item.uid}`}
              value={item.text}
              aria-label={`${t('decision.option', { n })}: ${itemLabel(i)}`}
              onChange={(e) => setOpt(o.uid, (x) => setListItem(x, kind, item.uid, e.target.value))}
              onKeyDown={(e) => {
                // Enter adds the next entry instead of submitting the form.
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const id = uid();
                  focusNext.current = `pc-${id}`;
                  setOpt(o.uid, (x) => addListItem(x, kind, { uid: id, text: '' }));
                }
              }}
            />
            <button
              type="button"
              className="ghost icon"
              aria-label={t('decision.removeItem', { label: itemLabel(i) })}
              title={t('decision.removeItem', { label: itemLabel(i) })}
              onClick={() => setOpt(o.uid, (x) => removeListItem(x, kind, item.uid))}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="ghost"
          onClick={() => {
            const id = uid();
            focusNext.current = `pc-${id}`;
            setOpt(o.uid, (x) => addListItem(x, kind, { uid: id, text: '' }));
          }}
        >
          + {t(kind === 'pros' ? 'decision.addPro' : 'decision.addCon')}
        </button>
      </div>
    );
  };

  return (
    <form className="card form wide" onSubmit={submit} noValidate>
      <h2>{p.heading}</h2>
      <label>
        {t('decision.title')}
        <input
          value={f.title}
          onChange={(e) => update((x) => ({ ...x, title: e.target.value }))}
          required
          maxLength={300}
          autoFocus
        />
      </label>
      <fieldset className="inline-group">
        <legend>{t('decision.scope')}</legend>
        {DECISION_SCOPES.map((s) => (
          <label key={s} className="inline">
            <input
              type="radio"
              name="scope"
              value={s}
              checked={f.scope === s}
              onChange={() => update((x) => ({ ...x, scope: s as DecisionScope }))}
            />
            {scopeLabel(s)}
          </label>
        ))}
      </fieldset>

      {mdField('context', 'decision.context')}

      <section className="spec-section edit" aria-labelledby="df-options">
        <h3 id="df-options">{t('decision.options')}</h3>
        {f.options.length === 0 && <p className="muted empty">{t('decision.noOptions')}</p>}
        {f.options.map((o, i) => {
          const n = i + 1;
          return (
            <fieldset key={o.uid} className="option-edit">
              <legend>{t('decision.option', { n })}</legend>
              <div className="section-head">
                <label className="grow">
                  {t('decision.optionName')}
                  <input
                    id={`opt-${o.uid}`}
                    value={o.name}
                    maxLength={200}
                    onChange={(e) => setOpt(o.uid, (x) => ({ ...x, name: e.target.value }))}
                  />
                </label>
                <button
                  type="button"
                  className="ghost danger"
                  onClick={() => update((x) => ({ ...x, options: removeOption(x.options, o.uid) }))}
                >
                  {t('decision.removeOption', { n })}
                </button>
              </div>
              <div className="section-head">
                <span className="muted small">{t('decision.optionDescription')}</span>
                <PreviewToggle on={preview.has(o.uid)} onToggle={() => togglePreview(o.uid)} />
              </div>
              {preview.has(o.uid) ? (
                <Markdown source={o.description} />
              ) : (
                <MarkdownEditor
                  value={o.description}
                  minLines={2}
                  label={`${t('decision.option', { n })}: ${t('decision.optionDescription')}`}
                  onChange={(v) => setOpt(o.uid, (x) => ({ ...x, description: v }))}
                />
              )}
              <div className="pc-cols">
                {list(o, n, 'pros')}
                {list(o, n, 'cons')}
              </div>
            </fieldset>
          );
        })}
        <button
          type="button"
          onClick={() => {
            const o = emptyOption();
            focusNext.current = `opt-${o.uid}`;
            update((x) => ({ ...x, options: [...x.options, o] }));
          }}
        >
          + {t('decision.addOption')}
        </button>
      </section>

      {mdField('decision', 'decision.decision')}
      {mdField('consequences', 'decision.consequences')}

      <section className="spec-section edit" aria-labelledby="df-links">
        <h3 id="df-links">{t('decision.links')}</h3>
        <LinkPicker
          project={p.project}
          idPrefix="df-link"
          value={{ specs: f.specs, requirements: f.requirements }}
          onChange={(l) => update((x) => ({ ...x, ...l }))}
        />
      </section>

      <label>
        {t('decision.originTask')}
        <input
          value={f.originTask}
          maxLength={100}
          placeholder={t('decision.originTaskHint')}
          onChange={(e) => update((x) => ({ ...x, originTask: e.target.value }))}
        />
      </label>

      {errors.length > 0 && (
        <div className="alert error" role="alert">
          {errors.map((k) => (
            <p key={k}>{t(k)}</p>
          ))}
        </div>
      )}
      {p.status}
      <div className="actions">
        <button type="submit" className="primary" disabled={p.busy}>
          {p.submitLabel}
        </button>
        <button type="button" onClick={p.onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}

function PreviewToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="ghost" aria-pressed={on} onClick={onToggle}>
      {on ? t('editor.edit') : t('editor.preview')}
    </button>
  );
}
