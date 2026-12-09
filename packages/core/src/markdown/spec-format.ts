import type { Priority, RevisionStatus } from '../db/types.ts';
import { validation } from '../errors.ts';
import {
  PRIORITY_LABEL,
  STATUS_LABEL,
  parseSpecKey,
  type RequirementInput,
  type SpecContent,
  type SpecDocument,
} from '../model.ts';
import {
  asNullableString,
  asString,
  asStringArray,
  normalizeBlock,
  renderFrontMatter,
  splitFrontMatter,
  splitHeadings,
} from './common.ts';

/** Canonical section headings of the exchange format (ADR-1). */
const SECTIONS: {
  key: Exclude<keyof SpecContent, 'requirements'> | 'requirements';
  heading: string;
}[] = [
  { key: 'context', heading: 'Context and Problem' },
  { key: 'goals', heading: 'Goals' },
  { key: 'nonGoals', heading: 'Non-Goals' },
  { key: 'requirements', heading: 'Requirements' },
  { key: 'constraints', heading: 'Constraints' },
  { key: 'openQuestions', heading: 'Open Questions' },
];

const statusByLabel = new Map(
  Object.entries(STATUS_LABEL).map(([k, v]) => [v, k as RevisionStatus]),
);
const priorityByLabel = new Map(Object.entries(PRIORITY_LABEL).map(([k, v]) => [v, k as Priority]));

function block(heading: string, body: string): string {
  const b = normalizeBlock(body);
  return b ? `${heading}\n\n${b}\n` : `${heading}\n`;
}

export function renderSpec(doc: SpecDocument): string {
  const { meta, content } = doc;
  const specNo = parseSpecKey(meta.id);
  if (specNo === null) throw validation(`Invalid spec id ${meta.id}`);
  const fm = renderFrontMatter([
    ['id', meta.id],
    ['title', meta.title],
    ['revision', meta.revision],
    ['status', STATUS_LABEL[meta.status]],
    ['owner', meta.owner],
    ['tags', meta.tags],
    ['based_on', meta.basedOn],
    ['approved_at', meta.approvedAt],
    ['approved_by', meta.approvedBy],
  ]);
  const parts: string[] = [`# ${meta.id}: ${meta.title}\n`];
  for (const s of SECTIONS) {
    if (s.key !== 'requirements') {
      parts.push(block(`## ${s.heading}`, content[s.key]));
      continue;
    }
    parts.push('## Requirements\n');
    for (const r of content.requirements) {
      if (r.number === undefined)
        throw validation('Requirement without number cannot be exported.');
      parts.push(block(`### REQ-${specNo}.${r.number} [${PRIORITY_LABEL[r.priority]}]`, r.text));
      for (const c of r.criteria) {
        if (c.number === undefined)
          throw validation('Criterion without number cannot be exported.');
        parts.push(block(`#### AC-${specNo}.${r.number}.${c.number}`, c.text));
      }
    }
  }
  return `${fm}\n${parts.join('\n')}`;
}

export function parseSpec(source: string): SpecDocument {
  const { data, body } = splitFrontMatter(source);
  const id = asString(data.id, 'id');
  const specNo = parseSpecKey(id);
  if (specNo === null) throw validation(`Invalid spec id "${id}" (expected SPEC-<n>).`);
  const statusLabel = asString(data.status ?? 'Draft', 'status');
  const status = statusByLabel.get(statusLabel);
  if (!status) throw validation(`Unknown status "${statusLabel}".`);
  const revision = Number(data.revision ?? 1);
  if (!Number.isInteger(revision) || revision < 1)
    throw validation('revision must be a positive integer.');
  const basedOnRaw = data.based_on;
  const basedOn = basedOnRaw === null || basedOnRaw === undefined ? null : Number(basedOnRaw);
  if (basedOn !== null && !Number.isInteger(basedOn))
    throw validation('based_on must be an integer or null.');

  const content: SpecContent = {
    context: '',
    goals: '',
    nonGoals: '',
    constraints: '',
    openQuestions: '',
    requirements: [],
  };
  const { preamble, blocks } = splitHeadings(body, 2);
  if (normalizeBlock(preamble.replace(/^# .*$/m, '')) !== '') {
    throw validation('Unexpected text before the first section heading.');
  }
  const seen = new Set<string>();
  for (const b of blocks) {
    const section = SECTIONS.find((s) => s.heading === b.heading);
    if (!section) throw validation(`Unknown section "## ${b.heading}".`);
    if (seen.has(section.key)) throw validation(`Duplicate section "## ${b.heading}".`);
    seen.add(section.key);
    if (section.key === 'requirements') content.requirements = parseRequirements(b.body, specNo);
    else content[section.key] = normalizeBlock(b.body);
  }

  return {
    meta: {
      id,
      title: asString(data.title, 'title'),
      revision,
      status,
      owner: asNullableString(data.owner, 'owner') ?? '',
      tags: asStringArray(data.tags, 'tags'),
      basedOn,
      approvedAt: asNullableString(data.approved_at, 'approved_at'),
      approvedBy: asStringArray(data.approved_by, 'approved_by'),
    },
    content,
  };
}

function parseRequirements(body: string, specNo: number): RequirementInput[] {
  const { preamble, blocks } = splitHeadings(body, 3);
  if (normalizeBlock(preamble) !== '')
    throw validation('Text in "Requirements" must belong to a requirement (### REQ-…).');
  const reqs: RequirementInput[] = [];
  const reqNumbers = new Set<number>();
  for (const b of blocks) {
    const m = /^REQ-(\d+)\.(\d+) \[(Must|Should|Could)\]$/.exec(b.heading);
    if (!m)
      throw validation(
        `Invalid requirement heading "### ${b.heading}" (expected "REQ-${specNo}.<n> [Must|Should|Could]").`,
      );
    if (Number(m[1]) !== specNo)
      throw validation(`Requirement ${b.heading} does not belong to SPEC-${specNo}.`);
    const number = Number(m[2]);
    if (reqNumbers.has(number)) throw validation(`Duplicate requirement REQ-${specNo}.${number}.`);
    reqNumbers.add(number);
    const inner = splitHeadings(b.body, 4);
    const criteria = inner.blocks.map((c) => {
      const cm = /^AC-(\d+)\.(\d+)\.(\d+)$/.exec(c.heading);
      if (!cm) throw validation(`Invalid criterion heading "#### ${c.heading}".`);
      if (Number(cm[1]) !== specNo || Number(cm[2]) !== number) {
        throw validation(`Criterion ${c.heading} does not belong to REQ-${specNo}.${number}.`);
      }
      return { number: Number(cm[3]), text: normalizeBlock(c.body) };
    });
    const acNumbers = new Set(criteria.map((c) => c.number));
    if (acNumbers.size !== criteria.length)
      throw validation(`Duplicate criterion in REQ-${specNo}.${number}.`);
    reqs.push({
      number,
      priority: priorityByLabel.get(m[3]!)!,
      text: normalizeBlock(inner.preamble),
      criteria,
    });
  }
  return reqs;
}
