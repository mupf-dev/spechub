import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentActor, AgentScope } from '../src/actor.ts';
import { setAgentScopeResolver } from '../src/context.ts';
import { proposeDecision } from '../src/services/decisions.ts';
import {
  addExternalRef,
  listExternalRefs,
  removeExternalRef,
} from '../src/services/external-refs.ts';
import { search } from '../src/services/search.ts';
import {
  approveRevision,
  archiveSpec,
  createDraft,
  createSpec,
  submitRevision,
  updateDraft,
  updateSpecMeta,
} from '../src/services/specs.ts';
import { auditOf, ctx, expectCode, makeAgent, makeTeam, uid, type Team } from './helpers.ts';

let t: Team;
beforeEach(async () => {
  t = await makeTeam();
});

describe('full-text search (REQ-1.23, ADR-4)', () => {
  it('AC-1.23.1: a word that only occurs in an acceptance criterion finds the spec', async () => {
    const word = `zorbex${uid()}`;
    await createSpec(ctx(t.contributor), t.key, {
      title: 'Login',
      content: {
        context: 'Users sign in.',
        requirements: [
          { priority: 'must', text: 'Sign in with SSO', criteria: [{ text: 'Given x' }] },
          {
            priority: 'should',
            text: 'Lock accounts',
            criteria: [{ text: `Given five failures, the account is ${word} locked` }],
          },
        ],
      },
    });
    const hits = await search(ctx(t.reader), t.key, word);
    expect(hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'spec',
          key: 'SPEC-1',
          title: 'Login',
          revision: 1,
          project: t.key,
        }),
        expect.objectContaining({
          type: 'requirement',
          key: 'REQ-1.2',
          spec: 'SPEC-1',
          title: 'Lock accounts',
          revision: 1,
        }),
      ]),
    );
    expect(hits).toHaveLength(2);
    // Snippets are HTML-escaped apart from <mark>.
    const html = `xss${uid()}`;
    await createSpec(ctx(t.contributor), t.key, {
      title: 'Escaping',
      content: { context: `${html} <script>alert(1)</script> & "quoted"` },
    });
    const [esc] = await search(ctx(t.reader), t.key, html);
    expect(esc!.snippet).toContain(`<mark>${html}</mark>`);
    // ts_headline drops tags; everything else that is special in HTML is escaped.
    expect(esc!.snippet).toContain('&#38; &#34;quoted');
    expect(esc!.snippet).not.toContain('script>');
    expect(esc!.snippet).not.toMatch(/<(?!\/?mark>)/);
    expect(hits.find((h) => h.type === 'spec')!.snippet).toContain(`<mark>${word}</mark>`);
    // Prefix match on the last term (search as you type).
    expect((await search(ctx(t.reader), t.key, word.slice(0, -3))).length).toBe(2);
    // Not a prefix match in the middle of a query.
    expect(await search(ctx(t.reader), t.key, `${word.slice(0, -3)} locked`)).toEqual([]);
  });

  it('ranks title matches first, filters by type and respects visibility', async () => {
    const w = `quarz${uid()}`;
    await createSpec(ctx(t.contributor), t.key, {
      title: 'Body only',
      content: { constraints: `Mentions ${w} once.` },
    });
    await createSpec(ctx(t.contributor), t.key, { title: `About ${w}` });
    await proposeDecision(ctx(t.contributor), t.key, {
      title: 'Decision',
      context: 'ctx',
      options: [{ name: 'Opt', pros: [`option mentions ${w}`] }],
    });
    const all = await search(ctx(t.reader), t.key, w);
    expect(all.map((h) => `${h.type}:${h.key}`).sort()).toEqual(
      ['decision:ADR-1', 'spec:SPEC-1', 'spec:SPEC-2'].sort(),
    );
    expect(all[0]).toMatchObject({ type: 'spec', key: 'SPEC-2' });
    const specs = await search(ctx(t.reader), t.key, w, { types: ['spec'] });
    expect(specs.map((h) => h.key)).toEqual(['SPEC-2', 'SPEC-1']);
    expect(await search(ctx(t.reader), t.key, w, { types: ['decision'] })).toEqual([
      expect.objectContaining({ type: 'decision', key: 'ADR-1', title: 'Decision' }),
    ]);
    expect(await search(ctx(t.reader), t.key, w, { limit: 1 })).toHaveLength(1);
    // Global search: only projects the caller can read.
    expect((await search(ctx(t.reader), null, w)).length).toBe(3);
    expect(await search(ctx(t.outsider), null, w)).toEqual([]);
    await expectCode(search(ctx(t.outsider), t.key, w), 'NOT_FOUND');
    await expectCode(search(ctx(t.reader), t.key, w, { limit: 0 }), 'VALIDATION_FAILED');
    await expectCode(
      search(ctx(t.reader), t.key, w, { types: ['task' as 'spec'] }),
      'VALIDATION_FAILED',
    );
    expect(await search(ctx(t.reader), t.key, '  ')).toEqual([]);
    expect(await search(ctx(t.reader), t.key, '!!! ---')).toEqual([]);
  });

  it('searches the latest and the latest approved revision; titles and drafts are kept current', async () => {
    const old = `alpha${uid()}`;
    const fresh = `beta${uid()}`;
    const s = await createSpec(ctx(t.contributor), t.key, {
      title: 'Spec',
      content: { goals: `old ${old}` },
    });
    await submitRevision(ctx(t.contributor), t.key, s.key, 1, 1);
    await approveRevision(ctx(t.maintainer), t.key, s.key, 1, 2);
    const d = await createDraft(ctx(t.contributor), t.key, s.key);
    await updateDraft(
      ctx(t.contributor),
      t.key,
      s.key,
      2,
      { goals: `new ${fresh}` },
      d.revision.version,
    );
    expect(await search(ctx(t.reader), t.key, old)).toEqual([
      expect.objectContaining({ key: 'SPEC-1', revision: 1 }),
    ]);
    expect(await search(ctx(t.reader), t.key, fresh)).toEqual([
      expect.objectContaining({ key: 'SPEC-1', revision: 2 }),
    ]);
    // A third revision makes revision 2 neither latest nor approved.
    await createDraft(ctx(t.contributor), t.key, s.key, { content: { goals: 'third' } });
    expect(await search(ctx(t.reader), t.key, fresh)).toEqual([]);
    const title = `gamma${uid()}`;
    await updateSpecMeta(ctx(t.contributor), t.key, s.key, { title }, 1);
    expect(await search(ctx(t.reader), t.key, title)).toEqual([
      expect.objectContaining({ key: 'SPEC-1', title }),
    ]);
    await archiveSpec(ctx(t.maintainer), t.key, s.key, 2);
    expect(await search(ctx(t.reader), t.key, title)).toEqual([]);
  });
});

describe('external references (REQ-1.24, ADR-12)', () => {
  const scopes = new Map<string, AgentScope>();
  beforeEach(async () => {
    scopes.clear();
    setAgentScopeResolver(async (_db, agent: AgentActor) => scopes.get(agent.agentId));
    await createSpec(ctx(t.contributor), t.key, { title: 'Spec' });
  });
  afterEach(() => setAgentScopeResolver(null));

  const ref = {
    system: 'github',
    type: 'issue',
    url: 'https://github.com/acme/shop/issues/7',
    externalId: 'acme/shop#7',
  };

  it('contributors add, everybody lists; one audit entry per write', async () => {
    const { entries } = await auditOf(() =>
      addExternalRef(ctx(t.contributor), t.key, { spec: 'SPEC-1' }, ref),
    );
    expect(entries.map((e) => [e.action, e.object_type])).toEqual([
      ['external_ref.added', 'external_ref'],
    ]);
    const list = await listExternalRefs(ctx(t.reader), t.key, { spec: 'SPEC-1' });
    expect(list).toEqual([
      {
        id: expect.any(String),
        system: 'github',
        type: 'issue',
        url: ref.url,
        externalId: 'acme/shop#7',
        createdAt: expect.any(String),
      },
    ]);
    const plain = await addExternalRef(
      ctx(t.maintainer),
      t.key,
      { spec: 'SPEC-1' },
      {
        system: 'jira',
        type: 'epic',
        url: 'http://jira.example/browse/X-1',
      },
    );
    expect(plain.externalId).toBeNull();
    expect(await listExternalRefs(ctx(t.reader), t.key, { spec: 'SPEC-1' })).toHaveLength(2);
    await expectCode(addExternalRef(ctx(t.reader), t.key, { spec: 'SPEC-1' }, ref), 'FORBIDDEN');
    await expectCode(
      addExternalRef(ctx(t.contributor), t.key, { spec: 'SPEC-9' }, ref),
      'NOT_FOUND',
    );
    await expectCode(listExternalRefs(ctx(t.outsider), t.key, { spec: 'SPEC-1' }), 'NOT_FOUND');
  });

  it('validates: URL must be http(s), system and type required', async () => {
    for (const bad of [
      { ...ref, url: 'javascript:alert(1)' },
      { ...ref, url: 'ftp://example.com/x' },
      { ...ref, url: 'not a url' },
      { ...ref, url: 'file:///etc/passwd' },
      { ...ref, system: '' },
      { ...ref, type: ' ' },
      { ...ref, externalId: 'x'.repeat(201) },
    ]) {
      await expectCode(
        addExternalRef(ctx(t.contributor), t.key, { spec: 'SPEC-1' }, bad),
        'VALIDATION_FAILED',
      );
    }
  });

  it('maintainers remove any reference, others only their own', async () => {
    const bot = makeAgent('bot');
    scopes.set(bot.agentId, 'propose');
    const mine = await addExternalRef(ctx(t.contributor), t.key, { spec: 'SPEC-1' }, ref);
    const theirs = await addExternalRef(ctx(t.maintainer2), t.key, { spec: 'SPEC-1' }, ref);
    const agents = await addExternalRef(ctx(bot), t.key, { spec: 'SPEC-1' }, ref);
    await expectCode(removeExternalRef(ctx(t.contributor), t.key, theirs.id), 'FORBIDDEN');
    await expectCode(removeExternalRef(ctx(bot), t.key, mine.id), 'FORBIDDEN');
    await expectCode(removeExternalRef(ctx(t.reader), t.key, mine.id), 'FORBIDDEN');
    await expectCode(removeExternalRef(ctx(t.outsider), t.key, mine.id), 'NOT_FOUND');
    await expectCode(removeExternalRef(ctx(t.maintainer), t.key, 'nope'), 'NOT_FOUND');
    const { entries } = await auditOf(() => removeExternalRef(ctx(t.contributor), t.key, mine.id));
    expect(entries.map((e) => e.action)).toEqual(['external_ref.removed']);
    await removeExternalRef(ctx(bot), t.key, agents.id);
    await removeExternalRef(ctx(t.maintainer), t.key, theirs.id);
    expect(await listExternalRefs(ctx(t.reader), t.key, { spec: 'SPEC-1' })).toEqual([]);
    await expectCode(removeExternalRef(ctx(t.maintainer), t.key, theirs.id), 'NOT_FOUND');
    // A reference of another project is invisible.
    const other = await makeTeam();
    await createSpec(ctx(other.contributor), other.key, { title: 'x' });
    const foreign = await addExternalRef(
      ctx(other.contributor),
      other.key,
      { spec: 'SPEC-1' },
      ref,
    );
    await expectCode(removeExternalRef(ctx(t.maintainer), t.key, foreign.id), 'NOT_FOUND');
  });
});
