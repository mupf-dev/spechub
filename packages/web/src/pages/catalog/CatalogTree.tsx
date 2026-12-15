import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import type {
  CatalogAnchor,
  CatalogControl,
  CatalogEdit,
  CatalogGroup,
  CatalogRevisionView,
} from '../../api/catalog-types';
import { ConflictOrError, Markdown } from '../../components/common';
import { t } from '../../i18n';
import {
  addControlEdit,
  addGroupEdit,
  buildCatalogTree,
  catalogAnchorDomId,
  catalogPath,
  controlEdits,
  controlForm,
  countControls,
  filterTree,
  groupEdit,
  groupOptions,
  isFiltering,
  pathToControl,
  propFilters,
  usedIds,
  validItemId,
  type ControlForm,
  type TreeFilter,
  type TreeNode,
} from '../../lib/catalogs';
import { CatalogAnchorThreads, CatalogCommentMarker, useOpenThreads } from './CatalogComments';

/** Trees with more controls start collapsed (except the way to the selected control). */
const OPEN_ALL_UP_TO = 150;

export type EditApi = {
  /** Applies edits to the draft; resolves when saved. */
  apply: (edits: CatalogEdit[]) => Promise<unknown>;
  pending: boolean;
  /** Reloads the revision after a 412 conflict. */
  reload: () => void;
};

/**
 * Group/control tree of a revision with filters (text, property such as `sec_level`,
 * withdrawn hidden by default), the control detail inline and — for drafts of compliance
 * managers — editing of groups and controls.
 */
export function CatalogTree({
  rev,
  selected,
  onSelect,
  edit,
}: {
  rev: CatalogRevisionView;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Set when the revision is an editable draft. */
  edit: EditApi | null;
}) {
  const [query, setQuery] = useState('');
  const [showWithdrawn, setShowWithdrawn] = useState(false);
  const [prop, setProp] = useState('');
  const tree = useMemo(() => buildCatalogTree(rev.groups, rev.controls), [rev]);
  const filters = useMemo(() => propFilters(rev.controls), [rev]);
  const selectedProp = prop ? (JSON.parse(prop) as { name: string; value: string }) : null;
  const f: TreeFilter = { query, showWithdrawn, prop: selectedProp };
  const shown = filterTree(tree, f);
  const total = rev.controls.filter((c) => showWithdrawn || !c.withdrawn).length;
  const n = countControls(shown);
  const openPath = new Set(selected ? (pathToControl(tree, selected) ?? []) : []);
  const openAll = isFiltering(f) || rev.controls.length <= OPEN_ALL_UP_TO;
  const [adding, setAdding] = useState<'group' | 'control' | null>(null);

  const ctx: TreeCtx = { rev, selected, onSelect, edit, openAll, openPath };
  return (
    <div className="catalog-tree-wrap">
      <div
        className="toolbar small cat-filters"
        role="search"
        aria-label={t('catalog.filter.label')}
      >
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('catalog.filter.query')}
          aria-label={t('catalog.filter.query')}
        />
        {filters.length > 0 && (
          <label className="inline">
            {t('catalog.filter.prop')}
            <select value={prop} onChange={(e) => setProp(e.target.value)}>
              <option value="">{t('catalog.filter.all')}</option>
              {filters.map((pf) => (
                <optgroup key={pf.name} label={pf.name}>
                  {pf.values.map((v) => (
                    <option key={v} value={JSON.stringify({ name: pf.name, value: v })}>
                      {pf.name}: {v}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        <label className="inline">
          <input
            type="checkbox"
            checked={showWithdrawn}
            onChange={(e) => setShowWithdrawn(e.target.checked)}
          />
          {t('catalog.filter.withdrawn', { n: rev.counts.withdrawn })}
        </label>
        <span className="muted" aria-live="polite">
          {t('catalog.filter.count', { n, total })}
        </span>
      </div>
      {edit && (
        <div className="toolbar small">
          <button type="button" className="small" onClick={() => setAdding('group')}>
            {t('catalog.edit.addGroup')}
          </button>
          <button type="button" className="small" onClick={() => setAdding('control')}>
            {t('catalog.edit.addControl')}
          </button>
        </div>
      )}
      {edit && adding === 'group' && (
        <AddGroupForm rev={rev} parentId={null} edit={edit} onDone={() => setAdding(null)} />
      )}
      {edit && adding === 'control' && (
        <AddControlForm
          rev={rev}
          groupId={null}
          parentControlId={null}
          edit={edit}
          onDone={() => setAdding(null)}
        />
      )}
      {rev.controls.length === 0 && rev.groups.length === 0 ? (
        <p className="muted">{edit ? t('catalog.tree.emptyDraft') : t('catalog.tree.empty')}</p>
      ) : shown.length === 0 ? (
        <p className="muted">{t('catalog.tree.noMatch')}</p>
      ) : (
        <ul className="cat-tree" aria-label={t('catalog.tree.label')}>
          {shown.map((node) => (
            <Node key={node.id} node={node} ctx={ctx} depth={0} />
          ))}
        </ul>
      )}
    </div>
  );
}

type TreeCtx = {
  rev: CatalogRevisionView;
  selected: string | null;
  onSelect: (id: string | null) => void;
  edit: EditApi | null;
  openAll: boolean;
  openPath: Set<string>;
};

function Node({ node, ctx, depth }: { node: TreeNode; ctx: TreeCtx; depth: number }) {
  return node.kind === 'group' ? (
    <GroupNode group={node.group} nodes={node.children} ctx={ctx} depth={depth} />
  ) : (
    <ControlNode control={node.control} nodes={node.children} ctx={ctx} depth={depth} />
  );
}

function OpenCount({ anchor }: { anchor: CatalogAnchor }) {
  const n = useOpenThreads(anchor);
  if (n === 0) return null;
  return (
    <span className="badge comment-count" title={t('comments.count', { n })}>
      {t('comments.count', { n })}
    </span>
  );
}

function GroupNode({
  group,
  nodes,
  ctx,
  depth,
}: {
  group: CatalogGroup;
  nodes: TreeNode[];
  ctx: TreeCtx;
  depth: number;
}) {
  const anchor: CatalogAnchor = { kind: 'group', key: group.id };
  const [mode, setMode] = useState<'edit' | 'control' | 'group' | null>(null);
  const open = ctx.openAll || ctx.openPath.has(group.id);
  const H = depth === 0 ? 'h3' : 'h4';
  const empty = nodes.length === 0;
  return (
    <li className="cat-group">
      {/* Remount when the default changes (filter on/off, other selection). */}
      <details open={open} key={String(open)}>
        <summary>
          <H className="cat-group-title" id={catalogAnchorDomId(anchor)} tabIndex={-1}>
            <code>{group.id}</code> {group.title}
            {group.class && <span className="muted small"> · {group.class}</span>}
          </H>
          <OpenCount anchor={anchor} />
        </summary>
        <div className="cat-group-body">
          <div className="toolbar small cat-item-actions">
            <CatalogCommentMarker anchor={anchor} />
            {ctx.edit && (
              <>
                <button type="button" className="ghost small" onClick={() => setMode('edit')}>
                  {t('catalog.edit.editGroup')}
                </button>
                <button type="button" className="ghost small" onClick={() => setMode('control')}>
                  {t('catalog.edit.addControl')}
                </button>
                <button type="button" className="ghost small" onClick={() => setMode('group')}>
                  {t('catalog.edit.addSubgroup')}
                </button>
                <RemoveButton
                  edit={ctx.edit}
                  op={{ op: 'remove_group', id: group.id }}
                  disabled={!empty}
                  title={empty ? undefined : t('catalog.edit.removeNonEmpty')}
                  confirmText={t('catalog.edit.confirmRemoveGroup', { id: group.id })}
                />
              </>
            )}
          </div>
          <CatalogAnchorThreads anchor={anchor} />
          {ctx.edit && mode === 'edit' && (
            <GroupEditForm group={group} edit={ctx.edit} onDone={() => setMode(null)} />
          )}
          {ctx.edit && mode === 'control' && (
            <AddControlForm
              rev={ctx.rev}
              groupId={group.id}
              parentControlId={null}
              edit={ctx.edit}
              onDone={() => setMode(null)}
            />
          )}
          {ctx.edit && mode === 'group' && (
            <AddGroupForm
              rev={ctx.rev}
              parentId={group.id}
              edit={ctx.edit}
              onDone={() => setMode(null)}
            />
          )}
          {nodes.length > 0 && (
            <ul>
              {nodes.map((n) => (
                <Node key={n.id} node={n} ctx={ctx} depth={depth + 1} />
              ))}
            </ul>
          )}
        </div>
      </details>
    </li>
  );
}

function ControlNode({
  control: c,
  nodes,
  ctx,
  depth,
}: {
  control: CatalogControl;
  nodes: TreeNode[];
  ctx: TreeCtx;
  depth: number;
}) {
  const anchor: CatalogAnchor = { kind: 'control', key: c.id };
  const isSel = ctx.selected === c.id;
  const path = catalogPath(ctx.rev.catalog, {
    revision: ctx.rev.number,
    control: isSel ? null : c.id,
  });
  return (
    <li
      className={`cat-control${c.withdrawn ? ' is-withdrawn' : ''}${isSel ? ' is-selected' : ''}`}
    >
      <Link
        to={path}
        replace
        preventScrollReset
        className="cat-control-row"
        id={catalogAnchorDomId(anchor)}
        aria-expanded={isSel}
        aria-current={isSel ? 'true' : undefined}
        onClick={(e) => {
          e.preventDefault();
          ctx.onSelect(isSel ? null : c.id);
        }}
      >
        <code className="cat-id">{c.label ?? c.id}</code>
        <span className="cat-title">{c.title}</span>
        {c.label && c.label !== c.id && <span className="muted small mono">{c.id}</span>}
        {c.withdrawn && (
          <span className="badge st-removed">
            <span className="badge-glyph" aria-hidden="true">
              ✕
            </span>
            {t('catalog.control.withdrawn')}
          </span>
        )}
        <OpenCount anchor={anchor} />
      </Link>
      {isSel && <ControlDetail control={c} ctx={ctx} />}
      {nodes.length > 0 && (
        <ul
          className="cat-enhancements"
          aria-label={t('catalog.control.enhancementsOf', { id: c.id })}
        >
          {nodes.map((n) => (
            <Node key={n.id} node={n} ctx={ctx} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

function ControlDetail({ control: c, ctx }: { control: CatalogControl; ctx: TreeCtx }) {
  const anchor: CatalogAnchor = { kind: 'control', key: c.id };
  const [mode, setMode] = useState<'edit' | 'enhancement' | null>(null);
  const hasChildren = ctx.rev.controls.some((x) => x.parentControlId === c.id);
  return (
    <div className="cat-detail reading-card" aria-label={t('catalog.control.detail', { id: c.id })}>
      <div className="toolbar small cat-item-actions">
        <CatalogCommentMarker anchor={anchor} />
        {ctx.edit && (
          <>
            <button type="button" className="ghost small" onClick={() => setMode('edit')}>
              {t('catalog.edit.editControl')}
            </button>
            <button type="button" className="ghost small" onClick={() => setMode('enhancement')}>
              {t('catalog.edit.addEnhancement')}
            </button>
            <RemoveButton
              edit={ctx.edit}
              op={{ op: 'remove_control', id: c.id }}
              disabled={hasChildren}
              title={hasChildren ? t('catalog.edit.removeNonEmpty') : undefined}
              confirmText={t('catalog.edit.confirmRemoveControl', { id: c.id })}
            />
          </>
        )}
      </div>
      {ctx.edit && mode === 'edit' ? (
        <ControlEditForm rev={ctx.rev} control={c} edit={ctx.edit} onDone={() => setMode(null)} />
      ) : (
        <>
          <Block title={t('catalog.control.statement')}>
            <Markdown source={c.statement} />
          </Block>
          {c.guidance.trim() && (
            <Block title={t('catalog.control.guidance')}>
              <Markdown source={c.guidance} />
            </Block>
          )}
          {(c.props.length > 0 || c.class || c.altId) && (
            <Block title={t('catalog.control.props')}>
              <dl className="meta facts cat-props">
                {c.class && (
                  <>
                    <dt>{t('catalog.control.class')}</dt>
                    <dd>{c.class}</dd>
                  </>
                )}
                {c.altId && (
                  <>
                    <dt>{t('catalog.control.altId')}</dt>
                    <dd>
                      <code>{c.altId}</code>
                    </dd>
                  </>
                )}
                {c.props.map((p, i) => (
                  <PropRow key={`${p.name}-${i}`} name={p.name} value={p.value} />
                ))}
              </dl>
            </Block>
          )}
          {c.links.length > 0 && (
            <Block title={t('catalog.control.links')}>
              <ul className="plain small">
                {c.links.map((l, i) => (
                  <li key={`${l.href}-${i}`}>
                    <LinkRef href={l.href} text={typeof l.text === 'string' ? l.text : undefined} />
                    {typeof l.rel === 'string' && <span className="muted"> ({l.rel})</span>}
                  </li>
                ))}
              </ul>
            </Block>
          )}
        </>
      )}
      {ctx.edit && mode === 'enhancement' && (
        <AddControlForm
          rev={ctx.rev}
          groupId={null}
          parentControlId={c.id}
          edit={ctx.edit}
          onDone={() => setMode(null)}
        />
      )}
      <CatalogAnchorThreads anchor={anchor} />
    </div>
  );
}

function PropRow({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </>
  );
}

/** Links: http(s) as external links, `#id` as links to controls of the same revision. */
function LinkRef({ href, text }: { href: string; text?: string }) {
  if (/^https?:\/\//i.test(href))
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {text ?? href}
      </a>
    );
  return <code>{text ? `${text} (${href})` : href}</code>;
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cat-block">
      <h4 className="muted small">{title}</h4>
      {children}
    </section>
  );
}

function RemoveButton({
  edit,
  op,
  disabled,
  title,
  confirmText,
}: {
  edit: EditApi;
  op: CatalogEdit;
  disabled: boolean;
  title?: string;
  confirmText: string;
}) {
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <button
        type="button"
        className="ghost small danger"
        disabled={disabled || edit.pending}
        title={title}
        onClick={() => {
          if (!window.confirm(confirmText)) return;
          setError(null);
          edit.apply([op]).catch((e: unknown) => setError(e));
        }}
      >
        {t('catalog.edit.remove')}
      </button>
      {error != null && (
        <ConflictOrError error={error} message={t('conflict.revision')} onReload={edit.reload} />
      )}
    </>
  );
}

function useSave(edit: EditApi, onDone: () => void) {
  const [error, setError] = useState<unknown>(null);
  const save = (edits: CatalogEdit[]) => {
    setError(null);
    if (edits.length === 0) {
      onDone();
      return;
    }
    edit.apply(edits).then(onDone, (e: unknown) => setError(e));
  };
  return { save, error };
}

function FormActions({ edit, onCancel }: { edit: EditApi; onCancel: () => void }) {
  return (
    <div className="actions">
      <button type="submit" className="primary" disabled={edit.pending}>
        {t('common.save')}
      </button>
      <button type="button" onClick={onCancel}>
        {t('common.cancel')}
      </button>
    </div>
  );
}

function ControlEditForm({
  rev,
  control,
  edit,
  onDone,
}: {
  rev: CatalogRevisionView;
  control: CatalogControl;
  edit: EditApi;
  onDone: () => void;
}) {
  const [f, setF] = useState<ControlForm>(() => controlForm(control));
  const [propsError, setPropsError] = useState(false);
  const { save, error } = useSave(edit, onDone);
  const set = <K extends keyof ControlForm>(k: K, v: ControlForm[K]) =>
    setF((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const edits = controlEdits(control, f);
    setPropsError(edits === null);
    if (edits) save(edits);
  };
  return (
    <form
      className="form cat-edit"
      onSubmit={submit}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
      aria-label={t('catalog.edit.editControlOf', { id: control.id })}
    >
      <div className="cols-2">
        <label>
          {t('catalog.control.label')}
          <input value={f.label} onChange={(e) => set('label', e.target.value)} maxLength={200} />
        </label>
        {!control.parentControlId && (
          <label>
            {t('catalog.control.group')}
            <select value={f.groupId} onChange={(e) => set('groupId', e.target.value)}>
              <option value="">{t('catalog.control.noGroup')}</option>
              {groupOptions(rev.groups).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label>
        {t('catalog.control.title')}
        <input
          value={f.title}
          onChange={(e) => set('title', e.target.value)}
          required
          maxLength={500}
          autoFocus
        />
      </label>
      <label>
        {t('catalog.control.statement')}
        <textarea
          value={f.statement}
          onChange={(e) => set('statement', e.target.value)}
          rows={6}
          maxLength={100000}
        />
      </label>
      <label>
        {t('catalog.control.guidance')}
        <textarea
          value={f.guidance}
          onChange={(e) => set('guidance', e.target.value)}
          rows={4}
          maxLength={100000}
        />
      </label>
      <label>
        {t('catalog.control.propsField')}
        <textarea
          value={f.propsText}
          onChange={(e) => set('propsText', e.target.value)}
          rows={3}
          className="mono"
          aria-invalid={propsError}
        />
        <small className={propsError ? 'error' : 'muted'}>{t('catalog.control.propsHelp')}</small>
      </label>
      <label className="inline">
        <input
          type="checkbox"
          checked={f.withdrawn}
          onChange={(e) => set('withdrawn', e.target.checked)}
        />
        {t('catalog.control.withdrawnField')}
      </label>
      <ConflictOrError error={error} message={t('conflict.revision')} onReload={edit.reload} />
      <FormActions edit={edit} onCancel={onDone} />
    </form>
  );
}

function GroupEditForm({
  group,
  edit,
  onDone,
}: {
  group: CatalogGroup;
  edit: EditApi;
  onDone: () => void;
}) {
  const [title, setTitle] = useState(group.title);
  const [cls, setCls] = useState(group.class ?? '');
  const { save, error } = useSave(edit, onDone);
  return (
    <form
      className="form cat-edit"
      onSubmit={(e) => {
        e.preventDefault();
        const op = groupEdit(group, title, cls);
        save(op ? [op] : []);
      }}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
      aria-label={t('catalog.edit.editGroupOf', { id: group.id })}
    >
      <label>
        {t('catalog.group.title')}
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          maxLength={500}
          autoFocus
        />
      </label>
      <label>
        {t('catalog.control.class')}
        <input value={cls} onChange={(e) => setCls(e.target.value)} maxLength={200} />
      </label>
      <ConflictOrError error={error} message={t('conflict.revision')} onReload={edit.reload} />
      <FormActions edit={edit} onCancel={onDone} />
    </form>
  );
}

function IdField({
  value,
  onChange,
  used,
}: {
  value: string;
  onChange: (v: string) => void;
  used: Set<string>;
}) {
  const id = value.trim();
  const invalid = id !== '' && !validItemId(id);
  const taken = used.has(id);
  return (
    <label>
      {t('catalog.edit.id')}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        maxLength={100}
        aria-invalid={invalid || taken}
        autoFocus
      />
      <small className={invalid || taken ? 'error' : 'muted'}>
        {taken ? t('catalog.edit.idTaken', { id }) : t('catalog.edit.idRule')}
      </small>
    </label>
  );
}

function AddGroupForm({
  rev,
  parentId,
  edit,
  onDone,
}: {
  rev: CatalogRevisionView;
  parentId: string | null;
  edit: EditApi;
  onDone: () => void;
}) {
  const [id, setId] = useState('');
  const [title, setTitle] = useState('');
  const used = useMemo(() => usedIds(rev), [rev]);
  const { save, error } = useSave(edit, onDone);
  const ok = validItemId(id.trim()) && !used.has(id.trim()) && !!title.trim();
  return (
    <form
      className="form cat-edit card"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) save([addGroupEdit({ id, title, parentId })]);
      }}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
    >
      <h4>
        {parentId ? t('catalog.edit.addSubgroupTo', { id: parentId }) : t('catalog.edit.addGroup')}
      </h4>
      <IdField value={id} onChange={setId} used={used} />
      <label>
        {t('catalog.group.title')}
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} />
      </label>
      <ConflictOrError error={error} message={t('conflict.revision')} onReload={edit.reload} />
      <FormActions edit={edit} onCancel={onDone} />
    </form>
  );
}

function AddControlForm({
  rev,
  groupId,
  parentControlId,
  edit,
  onDone,
}: {
  rev: CatalogRevisionView;
  groupId: string | null;
  parentControlId: string | null;
  edit: EditApi;
  onDone: () => void;
}) {
  const [id, setId] = useState('');
  const [label, setLabel] = useState('');
  const [title, setTitle] = useState('');
  const [statement, setStatement] = useState('');
  const used = useMemo(() => usedIds(rev), [rev]);
  const { save, error } = useSave(edit, onDone);
  const ok = validItemId(id.trim()) && !used.has(id.trim()) && !!title.trim();
  const heading = parentControlId
    ? t('catalog.edit.addEnhancementTo', { id: parentControlId })
    : groupId
      ? t('catalog.edit.addControlTo', { id: groupId })
      : t('catalog.edit.addControl');
  return (
    <form
      className="form cat-edit card"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) save([addControlEdit({ id, label, title, statement, groupId, parentControlId })]);
      }}
      onKeyDown={(e) => e.key === 'Escape' && onDone()}
    >
      <h4>{heading}</h4>
      <div className="cols-2">
        <IdField value={id} onChange={setId} used={used} />
        <label>
          {t('catalog.control.label')}
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={200} />
        </label>
      </div>
      <label>
        {t('catalog.control.title')}
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} />
      </label>
      <label>
        {t('catalog.control.statement')}
        <textarea
          value={statement}
          onChange={(e) => setStatement(e.target.value)}
          rows={4}
          maxLength={100000}
        />
      </label>
      <ConflictOrError error={error} message={t('conflict.revision')} onReload={edit.reload} />
      <FormActions edit={edit} onCancel={onDone} />
    </form>
  );
}
