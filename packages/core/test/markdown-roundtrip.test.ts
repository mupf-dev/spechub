import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseDecision, parseSpec, renderDecision, renderSpec } from '../src/markdown/index.ts';
import type { SpecDocument } from '../src/model.ts';
import {
  createDraft,
  createSpec,
  exportSpec,
  getSpec,
  importSpec,
  slugify,
  updateDraft,
} from '../src/services/specs.ts';
import { auditOf, ctx, expectCode, makeAgent, makeTeam, type Team } from './helpers.ts';

const docsDir = new URL('../../../docs/', import.meta.url);
const filesIn = (sub: string) =>
  readdirSync(new URL(sub, docsDir))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => ({ name: f, source: readFileSync(new URL(`${sub}${f}`, docsDir), 'utf8') }));

const specFiles = filesIn('specs/');
const decisionFiles = filesIn('decisions/');

describe('canonical Markdown files in docs/ (REQ-1.22)', () => {
  it('finds the documentation files', () => {
    expect(specFiles.length).toBeGreaterThan(0);
    expect(decisionFiles.length).toBeGreaterThanOrEqual(16);
  });

  for (const f of specFiles) {
    it(`spec ${f.name}: parse -> render is byte-identical`, () => {
      expect(renderSpec(parseSpec(f.source))).toBe(f.source);
    });
  }

  for (const f of decisionFiles) {
    it(`decision ${f.name}: parse -> render is byte-identical`, () => {
      expect(renderDecision(parseDecision(f.source))).toBe(f.source);
    });
  }
});

describe('import / export (AC-1.22.1)', () => {
  let t: Team;
  beforeEach(async () => {
    t = await makeTeam();
  });

  for (const f of specFiles) {
    it(`spec ${f.name}: import into an empty project and export again is identical`, async () => {
      const imported = await importSpec(ctx(t.maintainer), t.key, f.source);
      const doc = parseSpec(f.source);
      expect(imported.key).toBe(doc.meta.id);
      const out = await exportSpec(ctx(t.reader), t.key, imported.key, imported.revision.number);
      expect(out.markdown).toBe(f.source);
      expect(out.filename).toBe(`${doc.meta.id}-${slugify(doc.meta.title)}.md`);
    });
  }

  const approvedDoc: SpecDocument = {
    meta: {
      id: 'SPEC-7',
      title: 'Payments: retries, idempotency',
      revision: 4,
      status: 'approved',
      owner: 'Team Pay',
      tags: ['payments', 'p1'],
      basedOn: 2,
      approvedAt: '2026-11-30T08:15:00.000Z',
      approvedBy: ['Maria Muster'],
    },
    content: {
      context: 'Retries are unsafe.\n\n```ts\n## not a heading\n```',
      goals: '- idempotent',
      nonGoals: '',
      constraints: 'PSD2',
      openQuestions: '',
      requirements: [
        {
          number: 2,
          priority: 'must',
          text: 'Keys are unique.',
          criteria: [
            { number: 1, text: 'Given a key' },
            { number: 4, text: 'When reused' },
          ],
        },
        { number: 5, priority: 'could', text: 'Metrics.', criteria: [] },
      ],
    },
  };
  const approvedMd = renderSpec(approvedDoc);

  it('keeps number, revision, status and approval data; export is identical', async () => {
    expect(renderSpec(parseSpec(approvedMd))).toBe(approvedMd);
    const { entries } = await auditOf(() => importSpec(ctx(t.maintainer), t.key, approvedMd));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'spec.imported',
      actor_user_id: t.maintainer.userId,
    });
    const v = await getSpec(ctx(t.reader), t.key, 'SPEC-7');
    expect(v).toMatchObject({
      key: 'SPEC-7',
      latestApprovedRevision: 4,
      revision: {
        number: 4,
        status: 'approved',
        basedOn: 2,
        approvedAt: '2026-11-30T08:15:00.000Z',
        approvedBy: ['Maria Muster'],
      },
    });
    const out = await exportSpec(ctx(t.reader), t.key, 'SPEC-7');
    expect(out.markdown).toBe(approvedMd);
    expect(out.filename).toBe('SPEC-7-payments-retries-idempotency.md');
  });

  it('bumps counters: spec numbers, revision numbers, requirement and criterion numbers continue after the import', async () => {
    await importSpec(ctx(t.maintainer), t.key, approvedMd);
    expect((await createSpec(ctx(t.contributor), t.key, { title: 'next' })).key).toBe('SPEC-8');
    const d = await createDraft(ctx(t.contributor), t.key, 'SPEC-7');
    expect(d.revision).toMatchObject({ number: 5, basedOn: 4 });
    const u = await updateDraft(
      ctx(t.contributor),
      t.key,
      'SPEC-7',
      5,
      {
        requirements: [
          {
            number: 2,
            priority: 'must',
            text: 'Keys are unique.',
            criteria: [{ number: 4, text: 'x' }, { text: 'new' }],
          },
          { priority: 'should', text: 'New requirement' },
        ],
      },
      1,
    );
    expect(u.content.requirements.map((r) => [r.key, r.criteria.map((c) => c.key)])).toEqual([
      ['REQ-7.2', ['AC-7.2.4', 'AC-7.2.5']],
      ['REQ-7.6', []],
    ]);
  });

  it('an imported spec number that is taken -> CONFLICT', async () => {
    await createSpec(ctx(t.contributor), t.key, { title: 'one' });
    const md = renderSpec({
      ...approvedDoc,
      meta: { ...approvedDoc.meta, id: 'SPEC-1' },
      content: { ...approvedDoc.content, requirements: [] },
    });
    await expectCode(importSpec(ctx(t.maintainer), t.key, md), 'CONFLICT');
  });

  it('only human maintainers and admins may import', async () => {
    await expectCode(importSpec(ctx(t.contributor), t.key, approvedMd), 'FORBIDDEN');
    await expectCode(importSpec(ctx(makeAgent()), t.key, approvedMd), 'FORBIDDEN');
    expect((await importSpec(ctx(t.admin), t.key, approvedMd)).key).toBe('SPEC-7');
  });

  it('invalid files are rejected with VALIDATION_FAILED', async () => {
    await expectCode(
      importSpec(ctx(t.maintainer), t.key, '# no front matter'),
      'VALIDATION_FAILED',
    );
    await expectCode(
      importSpec(ctx(t.maintainer), t.key, approvedMd.replace('## Goals', '## Goalz')),
      'VALIDATION_FAILED',
    );
    await expectCode(
      importSpec(
        ctx(t.maintainer),
        t.key,
        approvedMd.replace('"2026-11-30T08:15:00.000Z"', 'yesterday'),
      ),
      'VALIDATION_FAILED',
    );
  });
});
