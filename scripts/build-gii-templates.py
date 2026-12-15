#!/usr/bin/env python3
"""Builds SpecHub catalog templates of German federal law from gesetze-im-internet.de as OSCAL.

Source: the official XML download of the Federal Ministry of Justice (BMJ) and juris GmbH,
https://www.gesetze-im-internet.de/<abbreviation>/xml.zip (DTD gii-norm 1.01). Laws and
ordinances are official works (amtliche Werke) under § 5 (1) UrhG and not protected by
copyright; only the consolidated text of the legal provisions is used (the documentation's
footnotes, "Fundstelle" comments, table of contents and promulgation formulas are left out).
Wording is unchanged; only the layout is converted to Markdown.

Templates (key: abbreviation on gesetze-im-internet.de):
    BFSG    bfsg       Barrierefreiheitsstärkungsgesetz
    BFSGV   bfsgv      Verordnung über die Barrierefreiheitsanforderungen für Produkte und
                       Dienstleistungen nach dem Barrierefreiheitsstärkungsgesetz
    BITV20  bitv_2_0   Barrierefreie-Informationstechnik-Verordnung (BITV 2.0)

Output (deterministic, gzip without timestamp):
    packages/core/templates/catalogs/<KEY>/catalog.json.gz

Structure (OSCAL 1.2.3 catalog, ADR-24): divisions (`Abschnitt`) are groups (`Abschnitt.2`,
class `abschnitt`); sections (`§`) are controls (`Par.5a`, class `paragraph`, label `§ 5a`)
with the text as statement; annexes are controls (`Anlage.1`, class `anlage`) in the group
`Anlagen`; repealed units ("(weggefallen)") are withdrawn controls without text. A law without divisions has its sections as catalog-level controls.

Usage (stdlib only; run with -I):
    python3 -I scripts/build-gii-templates.py [--key KEY ...] [--src KEY=FILE ...] [--out DIR]
FILE is the xml.zip or the extracted XML; without --src the zip is downloaded.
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
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

GII = 'https://www.gesetze-im-internet.de'
UUID_NS = uuid.UUID('3e9d4a61-7b2c-4f05-8c1e-9a6b2d7f4e18')

LAWS = {
    'BFSG': {
        'slug': 'bfsg',
        'title': 'Barrierefreiheitsstärkungsgesetz (BFSG)',
    },
    'BFSGV': {
        'slug': 'bfsgv',
        'title': 'Verordnung über die Barrierefreiheitsanforderungen für Produkte und '
                 'Dienstleistungen nach dem Barrierefreiheitsstärkungsgesetz (BFSGV)',
    },
    'BITV20': {
        'slug': 'bitv_2_0',
        'title': 'Barrierefreie-Informationstechnik-Verordnung (BITV 2.0)',
    },
}

# Editorial additions of the documentation, not part of the legal text.
SKIP = {'noindex', 'kommentar', 'FnR', 'Footnotes', 'fussnoten'}


def fetch(slug: str) -> bytes:
    req = urllib.request.Request(f'{GII}/{slug}/xml.zip',
                                 headers={'User-Agent': 'SpecHub-template-build/1'})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed https URL)
        return res.read()


def xml_of(raw: bytes) -> bytes:
    if raw[:2] == b'PK':
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            names = [n for n in z.namelist() if n.endswith('.xml')]
            if len(names) != 1:
                raise SystemExit(f'expected one XML file in the zip, found {names}')
            return z.read(names[0])
    return raw


def parse(xml: bytes) -> ET.Element:
    # The DTD is not needed (no entities beyond XML's own); drop the DOCTYPE for ElementTree.
    xml = re.sub(rb'<!DOCTYPE[^>]*>', b'', xml, count=1)
    return ET.fromstring(xml)


def norm(text: str) -> str:
    return re.sub(r'[ \t\r\n ]+', ' ', text).strip()


def inline(el: ET.Element, slug: str) -> str:
    """Text of an element with inline markup; nested lists and tables are not included."""
    out = [el.text or '']
    for c in el:
        if c.tag in SKIP:
            pass
        elif c.tag == 'BR':
            out.append('\n')
        elif c.tag in ('DL', 'table'):
            pass  # block content, handled by blocks()
        elif c.tag == 'B':
            t = norm(inline(c, slug))
            out.append(f'**{t}**' if t else '')
        elif c.tag == 'I':
            t = norm(inline(c, slug))
            out.append(f'*{t}*' if t else '')
        elif c.tag == 'IMG':
            out.append(image(c, slug))
        else:
            out.append(inline(c, slug))
        out.append(c.tail or '')
    return ''.join(out)


def image(img: ET.Element, slug: str) -> str:
    """An image as Markdown image linking the official graphic on gesetze-im-internet.de."""
    src = img.get('SRC') or ''
    m = re.fullmatch(r'(bgbl\d_\d{4})_(.+)', src)
    if not m:
        raise SystemExit(f'unexpected image {src}')
    return f'![{img.get("alt") or ""}]({GII}/normengrafiken/{m.group(1)}/{m.group(2)})'


def lines_md(text: str) -> str:
    lines = [norm(x) for x in text.split('\n')]
    return '\n'.join(x for x in lines if x).strip()


def para_text(el: ET.Element, slug: str) -> str:
    return lines_md(inline(el, slug))


BLOCK = {'DL', 'table', 'P', 'LA', 'DD', 'Content', 'entry', 'Title', 'pre'}


def blocks(el: ET.Element, slug: str) -> list[str]:
    """Markdown blocks of a container (Content, P, LA, DD, entry) in document order."""
    out: list[str] = []
    buf: list[str] = [el.text or '']

    def flush() -> None:
        t = lines_md(''.join(buf))
        if t:
            out.append(t)
        buf.clear()

    for c in el:
        if c.tag in SKIP:
            buf.append(c.tail or '')
            continue
        if c.tag not in BLOCK:
            if c.tag not in ('BR', 'B', 'I', 'SUP', 'SUB', 'IMG', 'U', 'small', 'span', 'NB'):
                raise SystemExit(f'unexpected element <{c.tag}>')
            wrapper = ET.Element('x')
            wrapper.append(c)
            buf.append(inline(wrapper, slug))  # inline() renders the child and its tail
            continue
        flush()
        if c.tag == 'DL':
            out.append(dl(c, slug))
        elif c.tag == 'table':
            out.extend(table(c, slug))
        elif c.tag == 'Title':
            tt = para_text(c, slug)
            if tt:
                out.append(f'**{tt}**')
        else:
            out.extend(blocks(c, slug))
        buf.append(c.tail or '')
    flush()
    return [b for b in out if b]


def escape_marker(dt: str) -> str:
    # "1." after a list bullet would start a nested ordered list in Markdown.
    return re.sub(r'^(\d+)\.', r'\1\\.', dt)


def dl(el: ET.Element, slug: str) -> str:
    items: list[str] = []
    marker = ''
    for c in el:
        if c.tag == 'DT':
            marker = escape_marker(norm(''.join(c.itertext())))
        elif c.tag == 'DD':
            content = blocks(c, slug)
            if not content:
                content = ['']
            s = f'- {marker} {content[0]}'.rstrip()
            for b in content[1:]:
                s += ('\n' if b.startswith('- ') else '\n\n') + b
            first, _, rest = s.partition('\n')
            if rest:
                s = first + '\n' + '\n'.join(('  ' + ln) if ln else ln for ln in rest.split('\n'))
            items.append(s)
            marker = ''
    return '\n'.join(items)


def table(el: ET.Element, slug: str) -> list[str]:
    """Tables carry layout only (e.g. an image with its caption): one block per cell."""
    out: list[str] = []
    for entry in el.iter('entry'):
        out.extend(blocks(entry, slug))
    return out


def markdown(content: ET.Element | None, slug: str) -> str:
    if content is None:
        return ''
    parts = blocks(content, slug)
    merged: list[str] = []
    for b in parts:
        if merged and b.startswith('- ') and merged[-1].startswith('- '):
            merged[-1] += '\n' + b
        else:
            merged.append(b)
    return re.sub(r'[ ]+\n', '\n', '\n\n'.join(merged)).strip()


def uuid_for(name: str) -> str:
    return str(uuid.uuid5(UUID_NS, name))


def meta_text(md: ET.Element, tag: str) -> str:
    el = md.find(tag)
    if el is None:
        return ''
    return ' '.join(x for x in (norm(s) for s in inline(el, '').split('\n')) if x)


def build(key: str, xml: bytes) -> dict:
    cfg = LAWS[key]
    slug = cfg['slug']
    root = parse(xml)
    norms = root.findall('norm')
    head = norms[0].find('metadaten')
    assert head is not None
    issued = head.findtext('ausfertigung-datum') or ''
    stand = ' '.join(norm(x.findtext('standkommentar') or '')
                     for x in head.findall('standangabe'))
    builddate = root.get('builddate') or ''
    if not re.fullmatch(r'\d{14}', builddate) or not re.fullmatch(r'\d{4}-\d\d-\d\d', issued):
        raise SystemExit(f'{key}: unexpected dates {builddate!r} {issued!r}')
    fund = head.find('fundstelle')
    citation = ''
    if fund is not None:
        citation = f'{fund.findtext("periodikum") or ""} {fund.findtext("zitstelle") or ""}'.strip()

    groups: list[dict] = []
    top: list[dict] = []
    current: dict | None = None
    annexes: list[dict] = []
    for n in norms[1:]:
        md = n.find('metadaten')
        assert md is not None
        content = n.find('textdaten/text/Content')
        gl = md.find('gliederungseinheit')
        enbez = norm(md.findtext('enbez') or '')
        if gl is not None:
            bez = norm(gl.findtext('gliederungsbez') or '')
            title = meta_text(gl, 'gliederungstitel')
            m = re.fullmatch(r'Abschnitt (\d+)', bez)
            if not m:
                raise SystemExit(f'{key}: unexpected division {bez!r}')
            current = {'id': f'Abschnitt.{m.group(1)}', 'class': 'abschnitt',
                       'title': title or bez, 'props': [{'name': 'label', 'value': bez}],
                       'controls': []}
            groups.append(current)
            continue
        if enbez in ('', 'Inhaltsübersicht', 'Eingangsformel', 'Schlussformel'):
            continue
        title = meta_text(md, 'titel')
        text = markdown(content, slug)
        m = re.fullmatch(r'§ (\d+[a-z]?)', enbez)
        a = re.fullmatch(r'Anlage (\d+)', enbez)
        if m:
            num = m.group(1)
            ctl = control(f'Par.{num}', 'paragraph', enbez, title or enbez, text,
                          f'{GII}/{slug}/__{num}.html')
            (current['controls'] if current is not None else top).append(ctl)
        elif a:
            num = a.group(1)
            annexes.append(control(f'Anlage.{num}', 'anlage', enbez, title or enbez, text,
                                   f'{GII}/{slug}/anlage_{num}.html'))
        else:
            raise SystemExit(f'{key}: unexpected unit {enbez!r}')
    if annexes:
        groups.append({'id': 'Anlagen', 'class': 'anlagen', 'title': 'Anlagen',
                       'controls': annexes})

    catalog: dict = {
        'uuid': uuid_for(f'{key}:catalog'),
        'metadata': {
            'title': cfg['title'],
            'published': f'{issued}T00:00:00Z',
            'last-modified': f'{builddate[:4]}-{builddate[4:6]}-{builddate[6:8]}T'
                             f'{builddate[8:10]}:{builddate[10:12]}:{builddate[12:14]}Z',
            'version': f'{citation}; Stand: {stand}' if stand else citation,
            'oscal-version': '1.2.3',
            'links': [{'href': f'{GII}/{slug}/', 'rel': 'canonical'}],
        },
    }
    if top:
        catalog['controls'] = top
    if groups:
        catalog['groups'] = groups
    return {'catalog': catalog}


def control(id_: str, cls: str, label: str, title: str, statement: str, href: str) -> dict:
    c = {
        'id': id_,
        'class': cls,
        'title': title,
        'props': [{'name': 'label', 'value': label}],
        'links': [{'href': href, 'rel': 'reference'}],
    }
    if title == '(weggefallen)' and not statement:
        c['props'].append({'name': 'status', 'value': 'withdrawn'})  # repealed
    elif statement:
        c['parts'] = [{'id': f'{id_}_smt', 'name': 'statement', 'prose': statement}]
    else:
        raise SystemExit(f'{id_}: no text')
    return c


def write(doc: dict, path: Path) -> tuple[int, str]:
    data = (json.dumps(doc, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=buf, compresslevel=9, mtime=0) as gz:
        gz.write(data)
    path.write_bytes(buf.getvalue())
    return len(data), hashlib.sha256(data).hexdigest()


def stats(doc: dict) -> str:
    cat = doc['catalog']
    n_groups = len(cat.get('groups', []))
    n_controls = len(cat.get('controls', [])) + sum(len(g['controls']) for g in cat.get('groups', []))
    return f'{n_groups} groups, {n_controls} controls'


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--key', action='append', choices=sorted(LAWS), help='default: all')
    ap.add_argument('--src', action='append', default=[], metavar='KEY=FILE',
                    help='local xml.zip or XML file; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    srcs = dict(s.split('=', 1) for s in args.src)
    for key in args.key or sorted(LAWS):
        raw = Path(srcs[key]).read_bytes() if key in srcs else fetch(LAWS[key]['slug'])
        xml = xml_of(raw)
        doc = build(key, xml)
        size, sha = write(doc, args.out / key / 'catalog.json.gz')
        print(f'{key}: source sha256 {hashlib.sha256(raw).hexdigest()} '
              f'(xml {hashlib.sha256(xml).hexdigest()}, {len(xml)} bytes), {stats(doc)}, '
              f'{size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
