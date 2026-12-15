#!/usr/bin/env python3
"""Builds the SpecHub catalog template of WCAG 2.2 (W3C Recommendation) as OSCAL.

Source: the W3C Recommendation "Web Content Accessibility Guidelines (WCAG) 2.2" of
12 December 2024 (the dated version below is the one the latest-version URL serves):

    https://www.w3.org/TR/2024/REC-WCAG22-20241212/

Licence: W3C Document License (2023), https://www.w3.org/copyright/document-license-2023/.
Copying and distributing the document or portions of it is permitted provided every copy
carries a link to the original, the copyright notice and the status of the document (all three
are in the catalog metadata, the template source and NOTICE.md). The wording is unchanged; only
the layout is converted to Markdown.

Only normative text is used (WCAG 2.2, 5.1: introductory material, appendices, notes and
examples are informative): the text of the principles, guidelines and success criteria.
Notes, "Understanding"/"How to Meet" links, "New" markers and the glossary are left out.

Output (deterministic, gzip without timestamp):
    packages/core/templates/catalogs/WCAG22/catalog.json.gz

Structure (OSCAL 1.2.3 catalog, ADR-24): the four principles are groups (`Principle.1`, class
`principle`), the guidelines are nested groups (`Guideline.1.1`, class `guideline`); each group
carries its normative sentence as an `overview` part. The 87 success criteria are controls
(`SC.1.1.1`, class `success-criterion`, label `1.1.1`) with the criterion text as statement and
the conformance level as prop `conformance-level` (`A`, `AA`, `AAA`) in `urn:spechub:oscal`.
4.1.1 Parsing (obsolete and removed in WCAG 2.2) is a withdrawn control without text.

Usage (stdlib only; run with -I):
    python3 -I scripts/build-wcag22-template.py [--src FILE] [--out DIR]
Without --src the document is downloaded.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import re
import sys
import urllib.request
import uuid
from html.parser import HTMLParser
from pathlib import Path

URL = 'https://www.w3.org/TR/2024/REC-WCAG22-20241212/'
LATEST = 'https://www.w3.org/TR/WCAG22/'
KEY = 'WCAG22'
UUID_NS = uuid.UUID('0b7c3d52-1c4e-4f7a-9a8e-6d2f4b1a5c33')
PUBLISHED = '2024-12-12T00:00:00Z'
LAST_MODIFIED = '2024-12-12T00:00:00Z'
SPECHUB_NS = 'urn:spechub:oscal'
VOID = {'br', 'img', 'hr', 'meta', 'link', 'input', 'wbr', 'source', 'col'}


class Node:
    def __init__(self, tag: str, attrs: dict[str, str], parent: 'Node | None') -> None:
        self.tag = tag
        self.attrs = attrs
        self.parent = parent
        self.children: list['Node | str'] = []

    def cls(self) -> set[str]:
        return set((self.attrs.get('class') or '').split())

    def elements(self) -> list['Node']:
        return [c for c in self.children if isinstance(c, Node)]

    def iter(self):
        yield self
        for c in self.elements():
            yield from c.iter()

    def text(self) -> str:
        return ''.join(c if isinstance(c, str) else c.text() for c in self.children)


class TreeBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node('#root', {}, None)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        node = Node(tag, {k: v or '' for k, v in attrs}, self.cur)
        self.cur.children.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(Node(tag, {k: v or '' for k, v in attrs}, self.cur))

    def handle_endtag(self, tag):
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.children.append(data)


def fetch() -> bytes:
    req = urllib.request.Request(URL, headers={'User-Agent': 'SpecHub-template-build/1'})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed https URL)
        return res.read()


def norm(text: str) -> str:
    return re.sub(r'\s+', ' ', text).strip()


def inline(n: Node | str) -> str:
    """Inline Markdown of a node (links lose their target, emphasis is kept)."""
    if isinstance(n, str):
        return re.sub(r'\s+', ' ', n)  # source line breaks are not significant
    if n.tag == 'br':
        return '\n'
    inner = ''.join(inline(c) for c in n.children)
    if n.tag in ('em', 'i') and inner.strip():
        return f'*{inner.strip()}*'
    if n.tag in ('strong', 'b') and inner.strip():
        return f'**{inner.strip()}**'
    if n.tag == 'code' and inner.strip():
        return f'`{inner.strip()}`'
    return inner


def para(n: Node) -> str:
    return '\n'.join(norm(line) for line in inline(n).split('\n')).strip()


SKIP_CLASSES = {'note', 'doclinks', 'conformance-level', 'change', 'header-wrapper', 'example'}


def blocks(el: Node, depth: int = 0) -> list[str]:
    """Markdown blocks of the normative content of `el` (paragraphs and lists)."""
    out: list[str] = []
    loose: list[Node | str] = []

    def flush() -> None:
        t = '\n'.join(norm(x) for x in ''.join(inline(c) for c in loose).split('\n')).strip()
        if t:
            out.append(t)
        loose.clear()

    for c in el.children:
        if isinstance(c, str) or c.tag in ('a', 'em', 'strong', 'i', 'b', 'code', 'abbr', 'span',
                                           'dfn', 'sup', 'sub', 'br', 'bdi', 'q'):
            if not (isinstance(c, Node) and c.cls() & SKIP_CLASSES):
                loose.append(c)
            continue
        flush()
        if c.cls() & SKIP_CLASSES or c.tag in ('section', 'h2', 'h3', 'h4', 'h5'):
            continue
        if c.tag == 'p':
            t = para(c)
            if t:
                out.append(t)
        elif c.tag in ('ul', 'ol'):
            out.append(list_md(c, depth))
        elif c.tag == 'dl':
            out.append(dl_md(c, depth))
        elif c.tag == 'div':
            out.extend(blocks(c, depth))
        else:
            raise SystemExit(f'unexpected element <{c.tag}> in normative text')
    flush()
    return out


def item(marker: str, content: list[str]) -> str:
    """A list item: the first block after the marker, further blocks indented below it."""
    if not content:
        return marker.rstrip()
    s = marker + content[0]
    for b in content[1:]:
        s += ('\n' if b.startswith(('- ', '1. ')) else '\n\n') + b
    first, _, rest = s.partition('\n')
    if not rest:
        return first
    return first + '\n' + '\n'.join(('  ' + ln) if ln else ln for ln in rest.split('\n'))


def list_md(el: Node, depth: int) -> str:
    items: list[str] = []
    for i, li in enumerate((c for c in el.elements() if c.tag == 'li'), 1):
        marker = f'{i}. ' if el.tag == 'ol' else '- '
        items.append(item(marker, blocks(li, depth + 1)))
    return '\n'.join(items)


def dl_md(el: Node, depth: int) -> str:
    items: list[str] = []
    term = ''
    for c in el.elements():
        if c.tag == 'dt':
            term = para(c)
        elif c.tag == 'dd':
            content = blocks(c, depth + 1)
            head = f'**{term}:** ' if term else ''
            if content:
                content = [head + content[0]] + content[1:]
            else:
                content = [head.strip()]
            items.append(item('- ', content))
            term = ''
    return '\n'.join(items)


def markdown(el: Node) -> str:
    return re.sub(r'[ ]+\n', '\n', '\n\n'.join(blocks(el)))


def uuid_for(name: str) -> str:
    return str(uuid.uuid5(UUID_NS, name))


def heading(sec: Node) -> tuple[str, str]:
    """(number, title) of a section from its h2/h3/h4 (`Success Criterion 1.1.1`, `Non-text Content`)."""
    h = next(x for x in sec.iter() if x.tag in ('h2', 'h3', 'h4'))
    secno = next(x for x in h.iter() if x.tag == 'bdi' and 'secno' in x.cls())
    number = norm(secno.text()).rstrip('.').split(' ')[-1]
    title = norm(''.join(c if isinstance(c, str) else c.text()
                         for c in h.children if c is not secno))
    return number, title


def find_sections(el: Node, cls: str) -> list[Node]:
    return [c for c in el.elements() if c.tag == 'section' and cls in c.cls()]


def build(raw: bytes) -> dict:
    tb = TreeBuilder()
    tb.feed(raw.decode('utf-8'))
    principles = [n for n in tb.root.iter() if n.tag == 'section' and 'principle' in n.cls()]
    if len(principles) != 4:
        raise SystemExit(f'expected 4 principles, found {len(principles)}')
    groups = []
    for p in principles:
        pn, ptitle = heading(p)
        gls = []
        for g in find_sections(p, 'guideline'):
            gn, gtitle = heading(g)
            controls = []
            for sc in find_sections(g, 'guideline'):
                sn, stitle = heading(sc)
                level_el = next((x for x in sc.iter() if 'conformance-level' in x.cls()), None)
                anchor = sc.attrs['id']
                ctl = {
                    'id': f'SC.{sn}',
                    'class': 'success-criterion',
                    'title': stitle,
                    'props': [{'name': 'label', 'value': sn}],
                    'links': [{'href': f'{LATEST}#{anchor}', 'rel': 'reference'}],
                }
                if level_el is None:
                    if not stitle.endswith('(Obsolete and removed)'):
                        raise SystemExit(f'success criterion {sn} without level')
                    ctl['props'].append({'name': 'status', 'value': 'withdrawn'})
                else:
                    level = re.fullmatch(r'\(Level (A{1,3})\)', norm(level_el.text()))
                    if not level:
                        raise SystemExit(f'success criterion {sn}: level {level_el.text()!r}')
                    ctl['props'].append({'name': 'conformance-level', 'ns': SPECHUB_NS,
                                         'value': level.group(1)})
                    text = markdown(sc)
                    if not text:
                        raise SystemExit(f'success criterion {sn} without text')
                    ctl['parts'] = [{'id': f'SC.{sn}_smt', 'name': 'statement', 'prose': text}]
                controls.append(ctl)
            gls.append({
                'id': f'Guideline.{gn}',
                'class': 'guideline',
                'title': gtitle,
                'props': [{'name': 'label', 'value': gn}],
                'links': [{'href': f'{LATEST}#{g.attrs["id"]}', 'rel': 'reference'}],
                'parts': [{'id': f'Guideline.{gn}_ovw', 'name': 'overview',
                           'prose': markdown(g)}],
                'controls': controls,
            })
        groups.append({
            'id': f'Principle.{pn}',
            'class': 'principle',
            'title': ptitle,
            'props': [{'name': 'label', 'value': pn}],
            'links': [{'href': f'{LATEST}#{p.attrs["id"]}', 'rel': 'reference'}],
            'parts': [{'id': f'Principle.{pn}_ovw', 'name': 'overview', 'prose': markdown(p)}],
            'groups': gls,
        })

    return {
        'catalog': {
            'uuid': uuid_for(f'{KEY}:catalog'),
            'metadata': {
                'title': 'Web Content Accessibility Guidelines (WCAG) 2.2',
                'published': PUBLISHED,
                'last-modified': LAST_MODIFIED,
                'version': 'W3C Recommendation 12 December 2024',
                'oscal-version': '1.2.3',
                'links': [{'href': URL, 'rel': 'canonical'},
                          {'href': LATEST, 'rel': 'latest-version'}],
            },
            'groups': groups,
        }
    }


def write(doc: dict, path: Path) -> tuple[int, str]:
    data = (json.dumps(doc, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=buf, compresslevel=9, mtime=0) as gz:
        gz.write(data)
    path.write_bytes(buf.getvalue())
    return len(data), hashlib.sha256(data).hexdigest()


def stats(doc: dict) -> str:
    n_groups = n_controls = 0
    levels: dict[str, int] = {}

    def walk(gs: list[dict]) -> None:
        nonlocal n_groups, n_controls
        for g in gs:
            n_groups += 1
            for c in g.get('controls', []):
                n_controls += 1
                for p in c['props']:
                    if p['name'] in ('conformance-level', 'status'):
                        levels[p['value']] = levels.get(p['value'], 0) + 1
            walk(g.get('groups', []))

    walk(doc['catalog']['groups'])
    return f'{n_groups} groups, {n_controls} controls {dict(sorted(levels.items()))}'


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--src', type=Path, help='local HTML file; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    raw = args.src.read_bytes() if args.src else fetch()
    doc = build(raw)
    size, sha = write(doc, args.out / KEY / 'catalog.json.gz')
    print(f'{KEY}: source sha256 {hashlib.sha256(raw).hexdigest()}, {stats(doc)}, '
          f'{size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
