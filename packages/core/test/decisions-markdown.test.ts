import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseDecision, renderDecision, type DecisionDocument } from '../src/markdown/index.ts';
import {
  exportDecision,
  getDecision,
  importDecision,
  proposeDecision,
} from '../src/services/decisions.ts';
import { createSpec, importSpec, slugify } from '../src/services/specs.ts';
import { auditOf, ctx, expectCode, makeAgent, makeTeam, type Team } from './helpers.ts';

const docsDir = new URL('../../../docs/', import.meta.url);
const filesIn = (sub: string) =>
  readdirSync(new URL(sub, docsDir))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ name: f, source: readFileSync(new URL(`${sub}${f}`, docsDir), 'utf8') }));

const specFiles = filesIn('specs/');
const decisionFiles = filesIn('decisions/');

describe('decision import / export (AC-1.22.1)', () => {
  let t: Team;
  beforeEach(async () => {
    t = await makeTeam();
  });

  it('all files in docs/decisions: import (after the specs they link) and export is byte-identical', async () => {
    for (const f of specFiles) await importSpec(ctx(t.maintainer), t.key, f.source);
    expect(decisionFiles).toHaveLength(24);
    for (const f of decisionFiles) {
      const { entries, error } = await auditOf(() =>
        importDecision(ctx(t.maintainer), t.key, f.source),
      );
      expect(error, f.name).toBeUndefined();
      expect(entries.map((e) => e.action)).toEqual(['decision.imported']);
    }
    for (const f of decisionFiles) {
      const doc = parseDecision(f.source);
      const out = await exportDecision(ctx(t.reader), t.key, doc.id);
      expect(out.markdown, f.name).toBe(f.source);
      expect(out.filename).toBe(`${doc.id}-${slugify(doc.title)}.md`);
    }
    // Numbers, status, decider and origin are kept; the counter continues after the highest.
    expect(await getDecision(ctx(t.reader), t.key, 'ADR-14')).toMatchObject({
      status: 'accepted',
      decider: 'mupf-dev',
      origin: { kind: 'agent', actor: 'claude', task: null },
    });
    const next = await proposeDecision(ctx(t.contributor), t.key, { title: 'Next' });
    expect(next.key).toBe(`ADR-${decisionFiles.length + 1}`);
  });

  const doc: DecisionDocument = {
    id: 'ADR-5',
    title: 'Retry policy: exponential, "capped"',
    status: 'superseded',
    scope: 'spec',
    specs: ['SPEC-1'],
    requirements: [],
    decider: 'Maria Muster',
    date: '2026-11-30',
    origin: { kind: 'agent', actor: 'claude', task: 'TASK-12' },
    supersedes: 'ADR-2',
    supersededBy: 'ADR-9',
    context: 'Retries hurt.\n\n```md\n## not a section\n```',
    options: [
      { name: 'Exponential', description: 'Doubling.', pros: ['safe', 'two\nlines'], cons: [] },
      { name: 'Fixed', description: '', pros: [], cons: ['storms'] },
    ],
    decision: 'Exponential, capped at 5 minutes.',
    consequences: '',
  };

  it('keeps number, status, decider, date, origin and supersede references', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'one' });
    const md = renderDecision(doc);
    expect(renderDecision(parseDecision(md))).toBe(md);
    const v = await importDecision(ctx(t.admin), t.key, md);
    expect(v).toMatchObject({
      key: 'ADR-5',
      status: 'superseded',
      decider: 'Maria Muster',
      date: '2026-11-30',
      decidedAt: '2026-11-30T00:00:00.000Z',
      origin: { kind: 'agent', actor: 'claude', task: 'TASK-12' },
      supersedes: 'ADR-2',
      supersededBy: 'ADR-9',
      options: doc.options,
      version: 1,
    });
    expect((await exportDecision(ctx(t.reader), t.key, 'ADR-5')).markdown).toBe(md);
    await expectCode(importDecision(ctx(t.admin), t.key, md), 'CONFLICT');
  });

  it('a proposed decision exported from one project imports identically into another', async () => {
    const content = { requirements: [{ priority: 'must' as const, text: 'r', criteria: [] }] };
    await createSpec(ctx(t.contributor), t.key, { title: 'one', content });
    const p = await proposeDecision(ctx(t.contributor), t.key, {
      title: 'Round trip',
      context: 'Some *context*.',
      options: [{ name: 'Only', description: 'd', pros: ['p'], cons: ['c'] }],
      decision: 'Do it.',
      consequences: '- fine',
      specs: ['SPEC-1'],
      requirements: ['REQ-1.1'],
    });
    const first = await exportDecision(ctx(t.reader), t.key, p.key);
    const t2 = await makeTeam();
    await createSpec(ctx(t2.contributor), t2.key, { title: 'one', content });
    await importDecision(ctx(t2.maintainer), t2.key, first.markdown);
    expect((await exportDecision(ctx(t2.reader), t2.key, p.key)).markdown).toBe(first.markdown);
  });

  it('only human maintainers import; links and fields are validated', async () => {
    const md = renderDecision({ ...doc, specs: [], scope: 'project' });
    await expectCode(importDecision(ctx(t.contributor), t.key, md), 'FORBIDDEN');
    await expectCode(importDecision(ctx(makeAgent()), t.key, md), 'FORBIDDEN');
    // The linked spec does not exist in the target project.
    await expectCode(
      importDecision(ctx(t.maintainer), t.key, renderDecision(doc)),
      'VALIDATION_FAILED',
    );
    for (const broken of [
      md.replace('date: 2026-11-30', 'date: yesterday'),
      md.replace('supersedes: ADR-2', 'supersedes: two'),
      md.replace('## Decision', '## Decisionz'),
      '# no front matter',
    ]) {
      await expectCode(importDecision(ctx(t.maintainer), t.key, broken), 'VALIDATION_FAILED');
    }
    expect((await importDecision(ctx(t.maintainer), t.key, md)).key).toBe('ADR-5');
  });
});
