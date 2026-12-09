"""Realistic SpecHub sample content and shared component markup for the mockups.

All three directions use the same markup; only tokens, direction CSS and the app shell
differ. Class names follow the components named in docs/ux/traceability-ux.md
(RefChip, link strip, Verknüpfungen panel, coverage).
"""
from html import escape as e

GLYPH = {  # status is never colour-only: glyph + text
    'approved': '✓', 'accepted': '✓', 'proposed': '◌', 'superseded': '→', 'rejected': '×',
    'uncovered': '○', 'covered': '◐', 'done': '●', 'evidenced': '✓', 'stale': '!',
}
COV_LABEL = {'uncovered': 'nicht abgedeckt', 'covered': 'abgedeckt', 'done': 'erledigt',
             'evidenced': 'mit Nachweis'}
TASK_LABEL = {'todo': 'Offen', 'progress': 'In Arbeit', 'blocked': 'Blockiert',
              'review': 'In Prüfung', 'done': 'Erledigt'}

# REQ-1.1 … REQ-1.29 in r2 (REQ-1.26 removed in r2)
REQ_COV = {
    '1.1': 'evidenced', '1.2': 'evidenced', '1.3': 'done', '1.4': 'evidenced',
    '1.5': 'covered', '1.6': 'covered', '1.7': 'done', '1.8': 'covered', '1.9': 'covered',
    '1.10': 'uncovered', '1.11': 'covered', '1.12': 'evidenced', '1.13': 'covered',
    '1.14': 'covered', '1.15': 'uncovered', '1.16': 'covered', '1.17': 'done',
    '1.18': 'uncovered', '1.19': 'covered', '1.20': 'covered', '1.21': 'covered',
    '1.22': 'uncovered', '1.23': 'uncovered', '1.24': 'covered', '1.25': 'evidenced',
    '1.27': 'done', '1.28': 'uncovered', '1.29': 'covered',
}
REQ_SHORT = {
    '1.1': 'Projekte und Rollen', '1.2': 'Specs mit Revisionen', '1.3': 'Spec-Vorlage',
    '1.4': 'Freigabe nur durch Menschen', '1.5': 'Review-Anfragen', '1.6': 'Diff zwischen Revisionen',
    '1.7': 'Entscheidungen (ADR)', '1.8': 'Entscheidungen verknüpfen', '1.9': 'Plan je Revision',
    '1.10': 'Aufgaben', '1.11': 'Stale-Markierung', '1.12': 'Abdeckung',
    '1.13': 'Reviews und Kommentare', '1.14': 'Agenten-Identität', '1.15': 'Fragen von Agenten',
    '1.16': 'Audit-Log', '1.17': 'Audit-Export', '1.18': 'Markdown-Import',
    '1.19': 'Markdown-Export', '1.20': 'REST-API', '1.21': 'Kontextpaket',
    '1.22': 'MCP-Server', '1.23': 'Webhooks', '1.24': 'Volltextsuche', '1.25': 'OIDC-Anmeldung',
    '1.27': 'Mehrsprachigkeit', '1.28': 'Barrierefreiheit', '1.29': 'Betrieb',
}

ADRS = {
    'ADR-1': ('Markdown with YAML front matter as exchange format', 'accepted'),
    'ADR-5': ('Web UI with React, Vite, CodeMirror and a typed message catalogue', 'accepted'),
    'ADR-7': ('Immutable revisions with stable requirement IDs and parallel drafts', 'accepted'),
    'ADR-8': ('Authorization model for humans and agents', 'accepted'),
    'ADR-9': ('Append-only audit log written in the same transaction', 'accepted'),
    'ADR-15': ('Rules for stale plans and tasks (assumption)', 'accepted'),
    'ADR-16': ('API conventions: errors, paging, ETags', 'accepted'),
    'ADR-20': ('Solo mode for single maintainers', 'proposed'),
    'ADR-22': ('Project-wide controls in context bundles', 'accepted'),
}

TASKS = {
    'TASK-1': ('Trace-Ansicht je Anforderung', 'done'),
    'TASK-2': ('Entscheidungen mit Anforderungen verknüpfen', 'progress'),
    'TASK-3': ('Stale-Markierung bei neuer Revision', 'todo'),
    'TASK-4': ('Volltextsuche über Specs und ADRs', 'progress'),
    'TASK-5': ('Import/Export Markdown', 'todo'),
    'TASK-6': ('Peek-Karten für Referenzen', 'review'),
    'TASK-7': ('Tastaturkürzel j/J für Verknüpfungen', 'todo'),
    'TASK-8': ('Suche findet Schlüssel wie REQ-1.8', 'blocked'),
}


def trunc(s, n):
    return s if len(s) <= n else s[: n - 1].rstrip() + '…'


def chip_adr(key, n=30, show_title=True):
    title, st = ADRS[key]
    lab = {'accepted': 'Angenommen', 'proposed': 'Vorgeschlagen – noch nicht verbindlich'}[st]
    t = f'<span class="chip-title">{e(trunc(title, n))}</span>' if show_title else ''
    return (f'<a class="chip chip-adr is-{st}" href="#" aria-label="{key} {e(title)}, {lab}">'
            f'<span class="chip-key">{key}</span>{t}'
            f'<span class="chip-glyph" aria-hidden="true">{GLYPH[st]}</span></a>')


def chip_task(key, n=28, stale=False, show_title=True):
    title, st = TASKS[key]
    t = f'<span class="chip-title">{e(trunc(title, n))}</span>' if show_title else ''
    s = '<span class="chip-stale" title="veraltet">!</span>' if stale else ''
    return (f'<a class="chip chip-task st-{st}" href="#" aria-label="{key} {e(title)}, '
            f'{TASK_LABEL[st]}"><span class="chip-bar" aria-hidden="true"></span>'
            f'<span class="chip-key">{key}</span>{t}{s}</a>')


def chip_req(key, title=None, state=None, n=26):
    t = f'<span class="chip-title">{e(trunc(title, n))}</span>' if title else ''
    cls = f' is-{state}' if state else ''
    extra = '<span class="chip-note">in r2 entfernt</span>' if state == 'removed' else ''
    return f'<a class="chip chip-req{cls}" href="#"><span class="chip-key">{key}</span>{t}{extra}</a>'


def chip_plain(key, kind='plan', state=None):
    cls = f' is-{state}' if state else ''
    return f'<a class="chip chip-{kind}{cls}" href="#"><span class="chip-key">{key}</span></a>'


def badge(status, label=None, glyph=True):
    lab = label or dict((k, l) for k, l, _ in __import__('tokens').STATUSES)[status]
    g = f'<span class="badge-glyph" aria-hidden="true">{GLYPH.get(status, "")}</span>' if glyph and GLYPH.get(status) else ''
    return f'<span class="badge st-{status}">{g}{e(lab)}</span>'


def cov(status, text=True):
    lab = COV_LABEL[status]
    t = f'<span class="cov-label">{lab}</span>' if text else ''
    return (f'<span class="cov cov-{status}" title="Abdeckung: {lab}">'
            f'<span class="cov-mark" aria-hidden="true"></span>{t}</span>')


def kbd(k):
    return f'<kbd>{e(k)}</kbd>'


def avatar(initials, agent=False):
    cls = ' is-agent' if agent else ''
    return f'<span class="avatar{cls}" aria-hidden="true">{initials}</span>'


# ---------------------------------------------------------------- spec page pieces

REQS = [
    {
        'key': 'REQ-1.10', 'prio': 'Muss', 'cov': 'uncovered', 'comments': 0,
        'text': 'A task has title, description, linked requirements and acceptance criteria, '
                'dependencies on other tasks of the same plan, status (<code>Todo</code>, '
                '<code>In Progress</code>, <code>Blocked</code>, <code>In Review</code>, '
                '<code>Done</code>), assignee (human or agent), evidence (URL plus type: PR, '
                'commit, test run, other) and assignee notes.',
        'adrs': [], 'tasks': [], 'evidence': 0,
        'acs': [('AC-1.10.1', 'Given task A depends on task B, when a dependency from B to A is '
                 'added, then it is rejected as a cycle.', 'uncovered', []),
                ('AC-1.10.2', 'Given a task, when evidence with an invalid URL is added, then it '
                 'is rejected.', 'uncovered', [])],
    },
    {
        'key': 'REQ-1.11', 'prio': 'Muss', 'cov': 'covered', 'comments': 2, 'selected': True,
        'text': 'When a new spec revision is approved, the system marks the plan and every task '
                'whose linked requirements or acceptance criteria changed or were removed as '
                'stale, and shows what changed.',
        'adrs': ['ADR-7', 'ADR-15'], 'tasks': ['TASK-3'], 'evidence': 0,
        'acs': [('AC-1.11.1', 'Given a task linked to REQ-1.2 and a new approved revision that '
                 'changes REQ-1.2, then the task is marked stale and shows the requirement diff.',
                 'covered', ['TASK-3']),
                ('AC-1.11.2', 'Given a task linked only to unchanged requirements, then it is not '
                 'marked stale, but the plan is marked stale.', 'uncovered', [])],
    },
    {
        'key': 'REQ-1.12', 'prio': 'Muss', 'cov': 'evidenced', 'comments': 0,
        'text': 'A coverage view shows per approved revision which requirements and acceptance '
                'criteria are not covered by any task, which are covered, and which are done and '
                'backed by evidence.',
        'adrs': ['ADR-22'], 'tasks': ['TASK-1'], 'evidence': 2,
        'acs': [('AC-1.12.1', 'Given three requirements of which two are linked to tasks, then '
                 'the third is shown as uncovered.', 'evidenced', ['TASK-1'])],
    },
    {
        'key': 'REQ-1.13', 'prio': 'Muss', 'cov': 'covered', 'comments': 0,
        'text': 'Reviews: a review request on a spec revision names reviewers. Comments are '
                'anchored at a section, a requirement or an acceptance criterion, can be answered '
                'and resolved.',
        'adrs': ['ADR-7', 'ADR-20'], 'tasks': ['TASK-6'], 'evidence': 1,
        'acs': [],
    },
]


def req_block(r, tight_titles=False):
    sel = ' is-selected' if r.get('selected') else ''
    n = 22 if tight_titles else 30
    adrs = ' '.join(chip_adr(a, n) for a in r['adrs']) or '<span class="none">keine Entscheidung</span>'
    tasks = ' '.join(chip_task(t, 26) for t in r['tasks']) or '<span class="none">keine Aufgabe</span>'
    com = (f'<button class="btn btn-ghost btn-xs comment-btn">Kommentare <span class="count">{r["comments"]}</span></button>'
           if r['comments'] else '<button class="btn btn-ghost btn-xs comment-btn">Kommentieren</button>')
    acs = ''
    for k, t, c, ts in r['acs']:
        tchips = ' '.join(chip_task(x, 20, show_title=True) for x in ts)
        acs += (f'<li class="ac"><div class="ac-head"><a class="ac-key" href="#">{k}</a>'
                f'<span class="ac-right">{cov(c, text=False)}{tchips}</span></div>'
                f'<p class="ac-text">{e(t)}</p></li>')
    acs_html = ''
    if acs and r.get('selected'):
        acs_html = f'<div class="acs"><div class="acs-label">Akzeptanzkriterien</div><ol>{acs}</ol></div>'
    elif acs:
        marks = ''.join(cov(c, text=False) for _, _, c, _ in r['acs'])
        acs_html = (f'<button class="disclosure ac-toggle" aria-expanded="false"><span aria-hidden="true">▸</span>'
                    f'{len(r["acs"])} Akzeptanzkriterien <span class="ac-marks">{marks}</span></button>')
    return f'''
<section class="req{sel}" id="{r['key']}" aria-labelledby="{r['key']}-h">
  <header class="req-head">
    <h3 id="{r['key']}-h"><a class="req-key" href="#{r['key']}">{r['key']}</a></h3>
    <span class="prio">{r['prio']}</span>
    {cov(r['cov'])}
    <span class="spacer"></span>
    {com}
  </header>
  <p class="req-text">{r['text']}</p>
  <div class="strip" role="group" aria-label="Verknüpfungen von {r['key']}">
    <div class="strip-row"><span class="strip-label">Entscheidungen</span><span class="strip-items">{adrs}</span></div>
    <div class="strip-row"><span class="strip-label">Aufgaben</span><span class="strip-items">{tasks}</span>
      <span class="strip-meta">Nachweise {r['evidence']}</span>
      <a class="strip-open" href="#">Verknüpfungen {kbd('l')} <span aria-hidden="true">›</span></a></div>
  </div>
  {acs_html}
</section>'''


def links_panel(closable=True):
    close = '<button class="icon-btn" aria-label="Schließen (Esc)">×</button>' if closable else ''
    return f'''
<aside class="links-panel" aria-labelledby="lp-h">
  <header class="lp-head">
    <div class="lp-title"><span class="lp-eyebrow">Verknüpfungen</span>
      <h2 id="lp-h"><span class="mono">REQ-1.11</span></h2></div>
    {close}
  </header>
  <div class="lp-meta"><span class="prio">Muss</span>{cov('covered')}<span class="lp-rev">Stand r2 · zuletzt freigegeben</span></div>
  <section class="lp-sec">
    <h3>Anforderung</h3>
    <p class="lp-text">When a new spec revision is approved, the system marks the plan and every task whose linked requirements or acceptance criteria changed or were removed as stale, and shows what changed.</p>
  </section>
  <section class="lp-sec">
    <h3>Akzeptanzkriterien <span class="count">2</span></h3>
    <ul class="lp-list">
      <li><a class="mono lp-k" href="#">AC-1.11.1</a>{cov('covered', False)}<span class="lp-t">Task linked to a changed requirement is marked stale</span>{chip_task('TASK-3', show_title=False)}</li>
      <li><a class="mono lp-k" href="#">AC-1.11.2</a>{cov('uncovered', False)}<span class="lp-t">Unchanged requirements: only the plan is stale</span><span class="none">keine Aufgabe</span></li>
    </ul>
  </section>
  <section class="lp-sec">
    <h3>Entscheidungen <span class="count">2</span></h3>
    <div class="lp-sub">Verknüpft · angenommen</div>
    <div class="lp-adr">{chip_adr('ADR-7', 40)}<p>A revision is a full snapshot: sections plus requirement and acceptance-criterion rows. Requirement IDs stay stable across revisions.</p></div>
    <div class="lp-adr">{chip_adr('ADR-15', 40)}<p>On approval of revision N, every plan bound to an earlier revision is marked stale. A task is stale if a linked requirement changed.</p></div>
    <button class="disclosure" aria-expanded="false"><span aria-hidden="true">▸</span> Gilt projektweit <span class="count">14</span></button>
    <button class="disclosure" aria-expanded="false"><span aria-hidden="true">▸</span> Abgelöst / abgelehnt <span class="count">0</span></button>
    <a class="lp-action" href="#">+ Entscheidung vorschlagen</a>
  </section>
  <section class="lp-sec">
    <h3>Aufgaben <span class="count">1</span></h3>
    <ul class="lp-tasks"><li>{chip_task('TASK-3', 40)}<span class="lp-plan">{chip_plain('PLAN-1', 'plan', 'stale')}</span></li></ul>
  </section>
  <section class="lp-sec">
    <h3>Nachweise <span class="count">0</span></h3>
    <p class="none">Noch kein Nachweis. Erscheint, sobald TASK-3 einen PR, Commit oder Testlauf verlinkt.</p>
  </section>
  <footer class="lp-foot"><button class="btn btn-secondary btn-sm">Kontext für Agenten kopieren {kbd('c')}</button>
    <span class="lp-hint">{kbd('j')} / {kbd('k')} nächste Anforderung</span></footer>
</aside>'''


def req_minimap(selected='1.11'):
    cells = ''
    for k, c in REQ_COV.items():
        sel = ' is-selected' if k == selected else ''
        cells += (f'<a class="mm-cell cov-{c}{sel}" href="#REQ-{k}" title="REQ-{k} {REQ_SHORT[k]}: '
                  f'{COV_LABEL[c]}"><span class="mm-key">{k.split(".")[1]}</span></a>')
    counts = {c: list(REQ_COV.values()).count(c) for c in COV_LABEL}
    legend = ''.join(f'<span class="mm-leg">{cov(c, False)}{COV_LABEL[c]} <b>{counts[c]}</b></span>'
                     for c in ('uncovered', 'covered', 'done', 'evidenced'))
    return f'''
<section class="minimap" aria-label="Abdeckung der Anforderungen in r2">
  <div class="mm-head"><span class="mm-title">Anforderungen <b>28</b> · abgedeckt <b>79 %</b></span><span class="mm-legend">{legend}</span></div>
  <div class="mm-cells">{cells}</div>
</section>'''


def coverage_bar():
    counts = {c: list(REQ_COV.values()).count(c) for c in COV_LABEL}
    segs = ''.join(f'<span class="cb-seg cov-{c}" style="flex:{counts[c]}"></span>'
                   for c in ('evidenced', 'done', 'covered', 'uncovered'))
    return f'<div class="cov-bar" role="img" aria-label="5 mit Nachweis, 4 erledigt, 13 abgedeckt, 6 nicht abgedeckt">{segs}</div>'


SPEC_TABS = [('Inhalt', None, True), ('Abdeckung', '79 %', False), ('Entscheidungen', '18', False),
             ('Pläne', '1', False), ('Fragen', '2', False), ('Reviews', None, False),
             ('Verlauf', None, False)]


def tabs(items):
    out = ''
    for label, count, active in items:
        c = f'<span class="tab-count">{count}</span>' if count else ''
        cur = ' aria-selected="true" class="tab is-active"' if active else ' aria-selected="false" class="tab"'
        out += f'<a role="tab"{cur} href="#">{label}{c}</a>'
    return f'<nav class="tabs" role="tablist" aria-label="Ansichten">{out}</nav>'


def crumbs(*parts):
    items = ''.join(f'<a href="#">{p}</a><span class="sep" aria-hidden="true">/</span>' for p in parts[:-1])
    return f'<nav class="crumbs" aria-label="Pfad">{items}<span aria-current="page">{parts[-1]}</span></nav>'


def spec_header(compact=False):
    return f'''
<header class="page-head">
  {crumbs('Projekte', 'SPECHUB', 'Specs', 'SPEC-1')}
  <div class="title-row">
    <h1><span class="title-key">SPEC-1</span> SpecHub – spec-driven development hub</h1>
  </div>
  <div class="meta-row">
    {badge('approved')}<span class="rev-pill">r2</span>
    <span class="meta">freigegeben am 09.12.2026 von <b>Lea Lead</b></span><span class="dot">·</span>
    <span class="meta">Verantwortlich <b>mupf-dev</b></span><span class="dot">·</span>
    <a class="meta-link" href="#">{badge('draft', 'Entwurf r3', False)} in Arbeit</a>
    <span class="tags"><span class="tag">product</span><span class="tag">core</span></span>
  </div>
  <div class="actions">
    <button class="btn btn-primary">Entwurf r3 bearbeiten {kbd('e')}</button>
    <button class="btn btn-secondary">Kontext für Agenten kopieren {kbd('c')}</button>
    <button class="btn btn-secondary">Markdown exportieren</button>
    <button class="btn btn-ghost">Vergleich r1 ↔ r2</button>
  </div>
  {tabs(SPEC_TABS)}
</header>'''


def spec_content(tight=False):
    reqs = ''.join(req_block(r, tight) for r in REQS)
    return f'''
<div class="doc">
  <h2 class="doc-h2">Requirements <span class="doc-h2-note">28 Anforderungen · 61 Akzeptanzkriterien</span></h2>
  {reqs}
</div>'''


# ---------------------------------------------------------------- decision page pieces

def decision_header():
    return f'''
<header class="page-head">
  {crumbs('Projekte', 'SPECHUB', 'Entscheidungen', 'ADR-15')}
  <div class="title-row"><h1><span class="title-key">ADR-15</span> Rules for stale plans and tasks (assumption)</h1></div>
  <div class="meta-row">{badge('approved', 'Angenommen')}
    <span class="meta">entschieden am 09.12.2026 von <b>mupf-dev</b></span><span class="dot">·</span>
    <span class="meta">vorgeschlagen von {avatar('cl', True)} <b>claude</b> <span class="agent-tag">Agent</span></span></div>
  <dl class="facts">
    <div><dt>Geltungsbereich</dt><dd>Spec-bezogen</dd></div>
    <div><dt>Betrifft</dt><dd>{chip_plain('SPEC-1', 'spec')} {chip_req('REQ-1.9', 'Plan je Revision')} {chip_req('REQ-1.11', 'Stale-Markierung')}</dd></div>
    <div><dt>Herkunft</dt><dd>Agent <b>claude</b> · Token <span class="mono">ci-agent</span> · ohne Aufgabe</dd></div>
    <div><dt>Ablöse</dt><dd><span class="none">löst keine Entscheidung ab · nicht abgelöst</span></dd></div>
  </dl>
  <div class="actions">
    <button class="btn btn-secondary">Verknüpfungen bearbeiten</button>
    <button class="btn btn-secondary">Durch neue Entscheidung ablösen</button>
    <button class="btn btn-ghost">Markdown exportieren</button>
    <button class="btn btn-ghost">Verlauf {kbd('h')}</button>
  </div>
</header>'''


def decision_body():
    return '''
<article class="prose">
  <section id="kontext"><h2>Kontext</h2>
    <p>The brief says plans and tasks whose linked requirements changed are marked stale, but not how staleness ends or whether plans move to the new revision. Agents need a deterministic rule, because the context bundle must state which requirement text a task was planned against.</p></section>
  <section id="optionen"><h2>Betrachtete Optionen</h2>
    <ol class="options">
      <li class="is-chosen"><div class="opt-head"><b>Stale on change, explicit rebase</b><span class="opt-tag">gewählt</span></div>
        <p>Mark plans and affected tasks stale on approval; a human or agent rebases explicitly.</p></li>
      <li><div class="opt-head"><b>Move plans automatically</b><span class="opt-tag is-out">verworfen</span></div>
        <p>Every approval silently moves plans to the new revision. Scope changes would go unnoticed.</p></li>
      <li><div class="opt-head"><b>Everything stale on any revision</b><span class="opt-tag is-out">verworfen</span></div>
        <p>Simple, but marks unaffected tasks and creates noise that teams learn to ignore.</p></li>
    </ol></section>
  <section id="entscheidung"><h2>Entscheidung</h2>
    <ul>
      <li>On approval of revision N, every plan bound to an earlier revision of the spec is marked stale. A task is stale if any linked requirement or acceptance criterion changed (text or priority) or was removed between the plan's revision and N; the change set is stored.</li>
      <li>Staleness is resolved by a human or a <code>propose</code> agent with “rebase to revision N”: links are re-validated (removed IDs must be unlinked), the task's revision pointer moves to N and the stale flag clears.</li>
      <li>A plan is rebased when all its tasks are rebased, or explicitly by a human.</li>
    </ul></section>
  <section id="konsequenzen"><h2>Konsequenzen</h2>
    <ul>
      <li><code>get_context_bundle</code> always renders requirement text of the latest approved revision and shows a warning with the diff when the task is stale.</li>
      <li>Stale marking runs inside the approval transaction and appends one <code>plan.marked_stale</code> audit entry per plan.</li>
    </ul></section>
</article>'''


def decision_panel():
    return f'''
<aside class="links-panel" aria-labelledby="dp-h">
  <header class="lp-head"><div class="lp-title"><span class="lp-eyebrow">Verknüpfungen</span><h2 id="dp-h"><span class="mono">ADR-15</span></h2></div></header>
  <section class="lp-sec">
    <h3>Betroffene Anforderungen <span class="count">2</span></h3>
    <ul class="lp-reqs">
      <li><div class="lp-row">{chip_req('REQ-1.9')}{cov('covered')}</div><p>A plan belongs to exactly one approved spec revision and contains a short implementation approach plus tasks.</p></li>
      <li><div class="lp-row">{chip_req('REQ-1.11')}{cov('covered')}</div><p>When a new spec revision is approved, the system marks the plan and every task whose linked requirements changed as stale.</p></li>
    </ul>
  </section>
  <section class="lp-sec">
    <h3>Auswirkung</h3>
    <div class="impact"><div><b>1</b><span>Aufgabe</span></div><div><b>0</b><span>erledigt</span></div><div><b>1</b><span>Plan veraltet</span></div></div>
    <ul class="lp-tasks"><li>{chip_task('TASK-3', 36)}<span class="lp-plan">{chip_plain('PLAN-1', 'plan', 'stale')}</span></li></ul>
  </section>
  <section class="lp-sec">
    <h3>Verwandte Entscheidungen</h3>
    <div class="lp-adr">{chip_adr('ADR-7', 40)}<p>teilt REQ-1.11</p></div>
    <div class="lp-adr">{chip_adr('ADR-20', 40)}<p>teilt REQ-1.9 · noch nicht verbindlich</p></div>
  </section>
  <section class="lp-sec">
    <h3>Verlauf</h3>
    <ol class="timeline">
      <li><span class="tl-dot st-approved"></span><div><b>Angenommen</b> von mupf-dev<span class="tl-time">09.12.2026, 16:40</span></div></li>
      <li><span class="tl-dot st-review"></span><div><b>Verknüpft</b> mit REQ-1.9 von Lea Lead<span class="tl-time">09.12.2026, 15:12</span></div></li>
      <li><span class="tl-dot st-draft"></span><div><b>Vorgeschlagen</b> von claude (Agent)<span class="tl-time">09.12.2026, 14:02</span></div></li>
    </ol>
  </section>
</aside>'''


# ---------------------------------------------------------------- plan page pieces

BOARD = [
    ('todo', [('TASK-3', None, ['REQ-1.9', 'REQ-1.11'], None, False, 0),
              ('TASK-5', None, [('REQ-1.26', 'removed')], None, True, 0),
              ('TASK-7', ('cl', True, 'claude'), ['REQ-1.8'], None, False, 0)]),
    ('progress', [('TASK-2', ('LL', False, 'Lea Lead'), ['REQ-1.8'], None, True, 1),
                  ('TASK-4', ('LL', False, 'Lea Lead'), ['REQ-1.24'], None, False, 0)]),
    ('blocked', [('TASK-8', ('cl', True, 'claude'), ['REQ-1.24'], 'wartet auf TASK-4', False, 0)]),
    ('review', [('TASK-6', ('cl', True, 'claude'), ['REQ-1.8', 'REQ-1.13'], None, False, 1)]),
    ('done', [('TASK-1', ('LL', False, 'Lea Lead'), ['REQ-1.12'], None, False, 2)]),
]


def task_card(key, who, reqs, note, stale, ev, focused=False):
    title, st = TASKS[key]
    f = ' is-focused' if focused else ''
    stl = '<span class="badge st-stale"><span class="badge-glyph">!</span>veraltet</span>' if stale else ''
    evh = f'<span class="ev" title="{ev} Nachweise">✓ {ev}</span>' if ev else ''
    whoh = (f'<span class="who">{avatar(who[0], who[1])}{who[2]}</span>' if who
            else '<span class="who none">nicht zugewiesen</span>')
    rq = ''
    for r in reqs:
        if isinstance(r, tuple):
            rq += chip_req(r[0], state=r[1])
        else:
            rq += chip_req(r)
    nt = f'<div class="card-note">{note}</div>' if note else ''
    return f'''<li class="card st-{st}{f}" tabindex="0"><div class="card-top"><span class="card-key">{key}</span>{stl}<span class="spacer"></span>{evh}</div>
<div class="card-title">{title}</div>{nt}<div class="card-foot">{whoh}<span class="card-reqs">{rq}</span></div></li>'''


def plan_header():
    return f'''
<header class="page-head">
  {crumbs('Projekte', 'SPECHUB', 'Pläne', 'PLAN-1')}
  <div class="title-row"><h1><span class="title-key">PLAN-1</span> Rückverfolgbarkeit umsetzen</h1></div>
  <div class="meta-row">{badge('stale', 'Veraltet')}
    <span class="meta">auf {chip_plain('SPEC-1', 'spec')} <b>r1</b> · neueste freigegebene Revision <b>r2</b></span><span class="dot">·</span>
    <span class="meta">angelegt 09.12.2026 von Lea Lead</span><span class="dot">·</span>
    <span class="meta progress-meta"><span class="progress" role="img" aria-label="1 von 8 erledigt"><span style="width:12.5%"></span></span><b>1/8</b> erledigt</span></div>
</header>
<div class="stale-banner" role="status">
  <div class="sb-icon" aria-hidden="true">!</div>
  <div class="sb-body">
    <p class="sb-title">Der Plan bezieht sich auf r1; neueste freigegebene Revision ist r2.</p>
    <div class="sb-row"><span class="sb-label">Geänderte Anforderungen</span><span class="sb-items">{chip_req('REQ-1.8', 'Entscheidungen verknüpfen')}{chip_req('REQ-1.26', state='removed')}</span></div>
    <div class="sb-row"><span class="sb-label">Veraltete Aufgaben</span><span class="sb-items">{chip_task('TASK-2', 26, True)}{chip_task('TASK-5', 26, True)}</span></div>
  </div>
  <div class="sb-actions"><button class="btn btn-secondary btn-sm">Vergleich r1 ↔ r2</button><button class="btn btn-warn btn-sm">Plan auf r2 umstellen …</button></div>
</div>'''


def plan_toolbar():
    return f'''
<div class="board-bar">
  <h2 class="board-h">Aufgaben</h2>
  <div class="seg" role="radiogroup" aria-label="Darstellung"><button class="seg-btn is-on" role="radio" aria-checked="true">Spalten</button><button class="seg-btn" role="radio" aria-checked="false">Liste</button></div>
  <button class="btn btn-secondary btn-sm">Filter: alle Zuständigen ▾</button>
  <span class="spacer"></span>
  <span class="board-help">{kbd('←')}{kbd('→')}{kbd('↑')}{kbd('↓')} bewegen · {kbd('Enter')} öffnet · {kbd('v')} Darstellung</span>
  <button class="btn btn-primary btn-sm">Aufgabe anlegen {kbd('n')}</button>
</div>'''


def board():
    cols = ''
    for st, cards in BOARD:
        items = ''.join(task_card(*c, focused=(c[0] == 'TASK-2')) for c in cards)
        cols += (f'<section class="col st-{st}" aria-label="{TASK_LABEL[st]}"><header class="col-head">'
                 f'<span class="col-mark"></span>{TASK_LABEL[st]}<span class="col-count">{len(cards)}</span></header>'
                 f'<ol class="col-list">{items}</ol></section>')
    return f'<div class="board">{cols}</div>'


def plan_approach():
    return '''<section class="approach"><h2>Umsetzungsansatz</h2><p>Trace-Ansichten zuerst (Verknüpfungen-Panel, Leiste je Anforderung), dann Abdeckung und Suche nach Schlüsseln. Peek-Karten ersetzen nackte Chips überall.</p></section>'''
