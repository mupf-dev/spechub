import { validation } from '../errors.ts';
import {
  asNullableString,
  asString,
  asStringArray,
  normalizeBlock,
  renderFrontMatter,
  splitFrontMatter,
  splitHeadings,
} from './common.ts';

export type DecisionStatus = 'proposed' | 'accepted' | 'rejected' | 'superseded';
export type DecisionOption = { name: string; description: string; pros: string[]; cons: string[] };
export type DecisionOrigin = {
  kind: 'human' | 'agent' | 'system';
  actor: string;
  task: string | null;
};

export type DecisionDocument = {
  id: string; // ADR-<n>
  title: string;
  status: DecisionStatus;
  scope: 'project' | 'spec';
  specs: string[];
  requirements: string[];
  decider: string | null;
  date: string;
  origin: DecisionOrigin;
  supersedes: string | null;
  supersededBy: string | null;
  context: string;
  options: DecisionOption[];
  decision: string;
  consequences: string;
};

export const DECISION_STATUS_LABEL: Record<DecisionStatus, string> = {
  proposed: 'Proposed',
  accepted: 'Accepted',
  rejected: 'Rejected',
  superseded: 'Superseded',
};
const statusByLabel = new Map(
  Object.entries(DECISION_STATUS_LABEL).map(([k, v]) => [v, k as DecisionStatus]),
);

const SECTIONS = ['Context', 'Options', 'Decision', 'Consequences'] as const;

function block(heading: string, body: string): string {
  const b = normalizeBlock(body);
  return b ? `${heading}\n\n${b}\n` : `${heading}\n`;
}

function list(items: string[]): string {
  return items.map((i) => `- ${i.replace(/\n/g, '\n  ')}`).join('\n');
}

export function renderDecision(d: DecisionDocument): string {
  const fm = renderFrontMatter([
    ['id', d.id],
    ['title', d.title],
    ['status', DECISION_STATUS_LABEL[d.status]],
    ['scope', d.scope],
    ['specs', d.specs],
    ['requirements', d.requirements],
    ['decider', d.decider],
    ['date', d.date],
    ['origin', { kind: d.origin.kind, actor: d.origin.actor, task: d.origin.task }],
    ['supersedes', d.supersedes],
    ['superseded_by', d.supersededBy],
  ]);
  const parts: string[] = [`# ${d.id}: ${d.title}\n`];
  const present = sectionPresence(d);
  if (present.context) parts.push(block('## Context', d.context));
  if (present.options) {
    parts.push('## Options\n');
    for (const o of d.options) {
      const inner: string[] = [];
      if (normalizeBlock(o.description)) inner.push(normalizeBlock(o.description));
      if (o.pros.length) inner.push(`**Pros**\n\n${list(o.pros)}`);
      if (o.cons.length) inner.push(`**Cons**\n\n${list(o.cons)}`);
      parts.push(block(`### ${o.name}`, inner.join('\n\n')));
    }
  }
  parts.push(block('## Decision', d.decision));
  if (present.consequences) parts.push(block('## Consequences', d.consequences));
  return `${fm}\n${parts.join('\n')}`;
}

/** Optional sections are omitted from the file when empty; Decision is always present. */
function sectionPresence(d: DecisionDocument) {
  return {
    context: normalizeBlock(d.context) !== '',
    options: d.options.length > 0,
    consequences: normalizeBlock(d.consequences) !== '',
  };
}

export function parseDecision(source: string): DecisionDocument {
  const { data, body } = splitFrontMatter(source);
  const id = asString(data.id, 'id');
  if (!/^ADR-\d+$/.test(id)) throw validation(`Invalid decision id "${id}" (expected ADR-<n>).`);
  const statusLabel = asString(data.status ?? 'Proposed', 'status');
  const status = statusByLabel.get(statusLabel);
  if (!status) throw validation(`Unknown decision status "${statusLabel}".`);
  const scope = asString(data.scope ?? 'project', 'scope');
  if (scope !== 'project' && scope !== 'spec')
    throw validation('scope must be "project" or "spec".');
  const o = (data.origin ?? {}) as Record<string, unknown>;
  const originKind = asString(o.kind ?? 'human', 'origin.kind');
  if (!['human', 'agent', 'system'].includes(originKind))
    throw validation('origin.kind must be human, agent or system.');

  const doc: DecisionDocument = {
    id,
    title: asString(data.title, 'title'),
    status,
    scope,
    specs: asStringArray(data.specs, 'specs'),
    requirements: asStringArray(data.requirements, 'requirements'),
    decider: asNullableString(data.decider, 'decider'),
    date: asString(data.date, 'date'),
    origin: {
      kind: originKind as DecisionOrigin['kind'],
      actor: asString(o.actor ?? '', 'origin.actor'),
      task: asNullableString(o.task, 'origin.task'),
    },
    supersedes: asNullableString(data.supersedes, 'supersedes'),
    supersededBy: asNullableString(data.superseded_by, 'superseded_by'),
    context: '',
    options: [],
    decision: '',
    consequences: '',
  };

  const { preamble, blocks } = splitHeadings(body, 2);
  if (normalizeBlock(preamble.replace(/^# .*$/m, '')) !== '') {
    throw validation('Unexpected text before the first section heading.');
  }
  const seen = new Set<string>();
  for (const b of blocks) {
    if (!(SECTIONS as readonly string[]).includes(b.heading))
      throw validation(`Unknown section "## ${b.heading}".`);
    if (seen.has(b.heading)) throw validation(`Duplicate section "## ${b.heading}".`);
    seen.add(b.heading);
    if (b.heading === 'Context') doc.context = normalizeBlock(b.body);
    else if (b.heading === 'Decision') doc.decision = normalizeBlock(b.body);
    else if (b.heading === 'Consequences') doc.consequences = normalizeBlock(b.body);
    else doc.options = parseOptions(b.body);
  }
  return doc;
}

function parseList(text: string, what: string): string[] {
  const items: string[] = [];
  for (const line of normalizeBlock(text).split('\n')) {
    if (line === '') continue;
    if (line.startsWith('- ')) items.push(line.slice(2));
    else if (line.startsWith('  ') && items.length) items[items.length - 1] += `\n${line.slice(2)}`;
    else throw validation(`${what} must be a bullet list ("- …").`);
  }
  return items;
}

function parseOptions(body: string): DecisionOption[] {
  const { preamble, blocks } = splitHeadings(body, 3);
  if (normalizeBlock(preamble) !== '')
    throw validation('Text in "Options" must belong to an option (### name).');
  return blocks.map((b) => {
    const text = normalizeBlock(b.body);
    const prosAt = text.search(/^\*\*Pros\*\*$/m);
    const consAt = text.search(/^\*\*Cons\*\*$/m);
    if (consAt >= 0 && prosAt > consAt)
      throw validation(`Option "${b.heading}": **Pros** must come before **Cons**.`);
    const descEnd = [prosAt, consAt].filter((i) => i >= 0)[0] ?? text.length;
    const pros =
      prosAt >= 0
        ? parseList(text.slice(prosAt + 8, consAt >= 0 ? consAt : undefined), 'Pros')
        : [];
    const cons = consAt >= 0 ? parseList(text.slice(consAt + 8), 'Cons') : [];
    return { name: b.heading, description: normalizeBlock(text.slice(0, descEnd)), pros, cons };
  });
}
