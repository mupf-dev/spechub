import type {
  DecisionInput,
  DecisionOption,
  DecisionScope,
  DecisionStatus,
  DecisionView,
  ProjectRole,
} from '../api/types';
import type { MessageKey } from '../i18n';
import { uid } from './draft';

/** Editable list entry (pro or con) with a client-only identity for React keys and focus. */
export type ListItem = { uid: string; text: string };
export type OptionDraft = {
  uid: string;
  name: string;
  description: string;
  pros: ListItem[];
  cons: ListItem[];
};
export type ListKind = 'pros' | 'cons';

/** Editable state of the propose/edit form. */
export type DecisionForm = {
  title: string;
  scope: DecisionScope;
  context: string;
  options: OptionDraft[];
  decision: string;
  consequences: string;
  specs: string[];
  requirements: string[];
  originTask: string;
};

export const emptyOption = (): OptionDraft => ({
  uid: uid(),
  name: '',
  description: '',
  pros: [],
  cons: [],
});

export function emptyForm(
  prefill: { specs?: string[]; requirements?: string[] } = {},
): DecisionForm {
  const specs = sortKeys(prefill.specs ?? []);
  return {
    title: '',
    scope: specs.length ? 'spec' : 'project',
    context: '',
    options: [emptyOption(), emptyOption()],
    decision: '',
    consequences: '',
    specs,
    requirements: sortKeys(prefill.requirements ?? []),
    originTask: '',
  };
}

const toItems = (list: string[]): ListItem[] => list.map((text) => ({ uid: uid(), text }));

export function toOptionDraft(o: DecisionOption): OptionDraft {
  return {
    uid: uid(),
    name: o.name,
    description: o.description,
    pros: toItems(o.pros),
    cons: toItems(o.cons),
  };
}

export function fromView(v: DecisionView): DecisionForm {
  return {
    title: v.title,
    scope: v.scope,
    context: v.context,
    options: v.options.map(toOptionDraft),
    decision: v.decision,
    consequences: v.consequences,
    specs: sortKeys(v.specs),
    requirements: sortKeys(v.requirements),
    originTask: v.origin.task ?? v.originTask ?? '',
  };
}

const isBlankOption = (o: OptionDraft) =>
  !o.name.trim() &&
  !o.description.trim() &&
  o.pros.every((p) => !p.text.trim()) &&
  o.cons.every((c) => !c.text.trim());

const cleanList = (list: ListItem[]) => list.map((i) => i.text.trim()).filter(Boolean);

/** Converts form state to the request body: trims, drops blank options and empty list entries. */
export function toDecisionInput(f: DecisionForm): DecisionInput {
  return {
    title: f.title.trim(),
    scope: f.scope,
    context: f.context,
    options: f.options
      .filter((o) => !isBlankOption(o))
      .map((o) => ({
        name: o.name.trim(),
        description: o.description,
        pros: cleanList(o.pros),
        cons: cleanList(o.cons),
      })),
    decision: f.decision,
    consequences: f.consequences,
    specs: sortKeys(f.specs),
    requirements: sortKeys(f.requirements),
    originTask: f.originTask.trim() || null,
  };
}

/** Client-side checks before sending; the server validates again. Returns message keys. */
export function validateForm(f: DecisionForm): MessageKey[] {
  const errors: MessageKey[] = [];
  if (!f.title.trim()) errors.push('decision.err.title');
  if (f.scope === 'spec' && f.specs.length === 0) errors.push('decision.err.scopeSpec');
  if (f.options.some((o) => !isBlankOption(o) && !o.name.trim()))
    errors.push('decision.err.optionName');
  return errors;
}

// Option list operations (immutable).

export function updateOption(
  options: OptionDraft[],
  id: string,
  fn: (o: OptionDraft) => OptionDraft,
): OptionDraft[] {
  return options.map((o) => (o.uid === id ? fn(o) : o));
}

export const removeOption = (options: OptionDraft[], id: string) =>
  options.filter((o) => o.uid !== id);

export function addListItem(o: OptionDraft, kind: ListKind, item: ListItem): OptionDraft {
  return { ...o, [kind]: [...o[kind], item] };
}

export function setListItem(o: OptionDraft, kind: ListKind, id: string, text: string): OptionDraft {
  return { ...o, [kind]: o[kind].map((i) => (i.uid === id ? { ...i, text } : i)) };
}

export function removeListItem(o: OptionDraft, kind: ListKind, id: string): OptionDraft {
  return { ...o, [kind]: o[kind].filter((i) => i.uid !== id) };
}

// Keys and links.

const SPEC_RE = /^SPEC-(\d+)$/;
const REQ_RE = /^REQ-(\d+)\.(\d+)$/;
const ADR_RE = /^ADR-(\d+)$/;

export const isSpecKey = (k: string) => SPEC_RE.test(k);
export const isRequirementKey = (k: string) => REQ_RE.test(k);
export const isDecisionKey = (k: string) => ADR_RE.test(k);

/** `REQ-3.4` → `SPEC-3`; null for anything else. */
export function specOfRequirement(req: string): string | null {
  const m = REQ_RE.exec(req);
  return m ? `SPEC-${m[1]}` : null;
}

/** Numeric parts of a key for natural ordering (SPEC-2 < SPEC-10, REQ-1.2 < REQ-1.10). */
function keyParts(k: string): number[] {
  return (k.match(/\d+/g) ?? []).map(Number);
}

export function compareKeys(a: string, b: string): number {
  const pa = a.replace(/[\d.]+$/, '');
  const pb = b.replace(/[\d.]+$/, '');
  if (pa !== pb) return pa < pb ? -1 : 1;
  const na = keyParts(a);
  const nb = keyParts(b);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const d = (na[i] ?? -1) - (nb[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

/** Unique, naturally sorted keys. */
export function sortKeys(keys: string[]): string[] {
  return [...new Set(keys)].sort(compareKeys);
}

export const addKey = (keys: string[], k: string) => sortKeys([...keys, k]);
export const removeKey = (keys: string[], k: string) => keys.filter((x) => x !== k);
export const toggleKey = (keys: string[], k: string) =>
  keys.includes(k) ? removeKey(keys, k) : addKey(keys, k);

// Permissions (UI only; the server decides).

const isWriter = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';
const isMaint = (r: ProjectRole | null | undefined) => r === 'admin' || r === 'maintainer';

/** Which decision actions to offer for a role and status (phase-2 contract, domain rules). */
export function decisionActions(role: ProjectRole | null | undefined, status: DecisionStatus) {
  return {
    edit: status === 'proposed' && isWriter(role),
    decide: status === 'proposed' && isMaint(role),
    links: (status === 'proposed' && isWriter(role)) || (status === 'accepted' && isMaint(role)),
  };
}

export const decisionPath = (project: string, adr: string) =>
  `/projects/${encodeURIComponent(project)}/decisions/${encodeURIComponent(adr)}`;
export const specPath = (project: string, spec: string) =>
  `/projects/${encodeURIComponent(project)}/specs/${encodeURIComponent(spec)}`;
/** Spec page with the trace panel of `req` open. */
export function requirementPath(project: string, req: string, spec?: string | null): string {
  const s = spec ?? specOfRequirement(req);
  if (!s) return `/projects/${encodeURIComponent(project)}`;
  return `${specPath(project, s)}?req=${encodeURIComponent(req)}#${encodeURIComponent(req)}`;
}
