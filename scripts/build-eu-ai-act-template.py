#!/usr/bin/env python3
"""Builds the SpecHub catalog templates of the EU AI Act (Regulation (EU) 2024/1689) as OSCAL.

Source: the official Official Journal text (XHTML manifestation) from the Publications Office
of the European Union (Cellar), the same document EUR-Lex serves for CELEX 32024R1689:

    http://publications.europa.eu/resource/celex/32024R1689
    (Accept: application/xhtml+xml, Accept-Language: eng | deu)

Reuse: EU legislation; reuse of the document is authorised under Commission Decision
2011/833/EU (attribution, no distortion of meaning). Only the legal text of the articles and
annexes is used (recitals, signatures and the title page are left out); wording is unchanged,
only the layout is converted to Markdown.

Output (deterministic, gzip without timestamp):
    packages/core/templates/catalogs/EUAIACT/catalog.json.gz     (English)
    packages/core/templates/catalogs/EUAIACTDE/catalog.json.gz   (German)

Structure (OSCAL 1.2.3 catalog, ADR-24): chapters are groups (`Ch.III`, class `chapter`),
sections are nested groups (`Ch.III.Sec.2`, class `section`), articles are controls (`Art.13`,
class `article`) with the statement part holding the article text; the annexes are a group
`Annexes` with one control per annex (`Annex.III`, class `annex`).

Usage (stdlib only; run with -I):
    python3 -I scripts/build-eu-ai-act-template.py [--en FILE] [--de FILE] [--out DIR]
Without --en/--de the documents are downloaded from Cellar.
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
from pathlib import Path

CELLAR = 'http://publications.europa.eu/resource/celex/32024R1689'
ELI = 'http://data.europa.eu/eli/reg/2024/1689/oj'
NS = '{http://www.w3.org/1999/xhtml}'
UUID_NS = uuid.UUID('6f2b8c1e-5a0d-4e8b-9a43-2f6b1e7c9d10')
PUBLISHED = '2024-07-12T00:00:00Z'
# Fixed so that the build is reproducible; the text is the original 2024 publication.
LAST_MODIFIED = '2024-07-12T00:00:00Z'

LANGS = {
    'en': {
        'accept': 'eng',
        'key': 'EUAIACT',
        'title': 'Regulation (EU) 2024/1689 – Artificial Intelligence Act',
        'version': 'OJ L, 2024/1689, 12.7.2024',
        'annexes': 'Annexes',
    },
    'de': {
        'accept': 'deu',
        'key': 'EUAIACTDE',
        'title': 'Verordnung (EU) 2024/1689 – Verordnung über künstliche Intelligenz (KI-Verordnung)',
        'version': 'ABl. L, 2024/1689, 12.7.2024',
        'annexes': 'Anhänge',
    },
}

ROMAN = re.compile(r'^[IVXLC]+$')


def fetch(lang: str) -> bytes:
    req = urllib.request.Request(
        CELLAR,
        headers={
            'Accept': 'application/xhtml+xml',
            'Accept-Language': LANGS[lang]['accept'],
            'User-Agent': 'SpecHub-template-build/1',
        },
    )
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed https/http URL)
        return res.read()


def local(tag: str) -> str:
    return tag[len(NS):] if tag.startswith(NS) else tag


def norm(text: str) -> str:
    return re.sub(r'\s+', ' ', text).strip()  # \s includes the OJ's non-breaking spaces


def text_of(el: ET.Element) -> str:
    return norm(''.join(el.itertext()))


def classes(el: ET.Element) -> set[str]:
    return set((el.get('class') or '').split())


def first_word_cap(s: str) -> str:
    """`CHAPTER III` -> `Chapter III`, `ANNEX IV` -> `Annex IV`."""
    head, _, tail = s.partition(' ')
    return head[:1] + head[1:].lower() + (' ' + tail if tail else '')


def blocks(el: ET.Element, depth: int = 0) -> list[str]:
    """Markdown blocks of the content of `el` (paragraphs, point lists)."""
    out: list[str] = []
    for child in el:
        tag = local(child.tag)
        cls = classes(child)
        if tag == 'p':
            if cls & {'oj-ti-art', 'oj-sti-art', 'oj-doc-ti', 'oj-ti-section-1', 'oj-ti-section-2'}:
                continue
            t = text_of(child)
            if not t:
                continue
            # Paragraph numbers are followed by non-breaking spaces in the OJ layout.
            t = re.sub(r'^(\d+[a-z]?\.)\s+', r'\1 ', t)
            if 'oj-ti-grseq-1' in cls:
                t = f'**{t}**'
            out.append(t)
        elif tag == 'table':
            out.extend(point_list(child, depth))
        elif tag == 'div':
            if 'eli-title' in cls:
                continue
            out.extend(blocks(child, depth))
        else:
            t = text_of(child)
            if t:
                out.append(t)
    return out


def point_list(table: ET.Element, depth: int) -> list[str]:
    """A two-column OJ table (`(a)` | text) as Markdown list items."""
    items: list[str] = []
    for tr in direct_rows(table):
        tds = [c for c in tr if local(c.tag) == 'td']
        if len(tds) < 2:  # (marker | text), Annex I: (empty | marker | text)
            continue
        marker = text_of(tds[-2])
        inner = blocks(tds[-1], depth + 1)
        if not inner:
            continue
        indent = '  '
        first, rest = inner[0], inner[1:]
        item = f'- {marker} {first}'.rstrip()
        for b in rest:
            sub = b.replace('\n', '\n' + indent)
            sep = '\n' if b.startswith('- ') else '\n\n'
            item += f'{sep}{indent}{sub}'
        items.append(item)
    return ['\n'.join(items)] if items else []


def direct_rows(table: ET.Element):
    for part in table:
        if local(part.tag) == 'tbody':
            for tr in part:
                if local(tr.tag) == 'tr':
                    yield tr
        elif local(part.tag) == 'tr':
            yield part


def markdown(el: ET.Element) -> str:
    parts = blocks(el)
    # Consecutive list blocks belong to one list.
    out: list[str] = []
    for b in parts:
        if out and b.startswith('- ') and out[-1].startswith('- '):
            out[-1] += '\n' + b
        else:
            out.append(b)
    return re.sub(r'[ ]+\n', '\n', '\n\n'.join(out))


def uuid_for(name: str) -> str:
    return str(uuid.uuid5(UUID_NS, name))


def control(id_: str, cls: str, label: str, title: str, statement: str, href: str) -> dict:
    return {
        'id': id_,
        'class': cls,
        'title': title,
        'props': [{'name': 'label', 'value': label}],
        'links': [{'href': href, 'rel': 'reference'}],
        'parts': [{'id': f'{id_}_smt', 'name': 'statement', 'prose': statement}],
    }


def build(lang: str, raw: bytes) -> dict:
    cfg = LANGS[lang]
    root = ET.parse(io.BytesIO(raw)).getroot()
    groups: list[dict] = []
    by_id: dict[str, dict] = {}

    def group_for(div_id: str, div: ET.Element) -> dict:
        if div_id in by_id:
            return by_id[div_id]
        heads = [text_of(p) for p in div if local(p.tag) == 'p' and 'oj-ti-section-1' in classes(p)]
        title_div = next((d for d in div if d.get('id') == f'{div_id}.tit_1'), None)
        title = text_of(title_div) if title_div is not None else ''
        label = first_word_cap(heads[0]) if heads else div_id
        if '.sct_' in div_id:
            chapter, sct = div_id.split('.sct_')
            gid = f'Ch.{chapter[4:]}.Sec.{sct}'
            g = {'id': gid, 'class': 'section', 'title': title or label,
                 'props': [{'name': 'label', 'value': label}]}
            parent = by_id[chapter]
            parent.setdefault('groups', []).append(g)
        else:
            gid = f'Ch.{div_id[4:]}'
            g = {'id': gid, 'class': 'chapter', 'title': title or label,
                 'props': [{'name': 'label', 'value': label}]}
            groups.append(g)
        by_id[div_id] = g
        return g

    def walk(el: ET.Element, container: dict | None) -> None:
        for child in el:
            cid = (child.get('id') or '') if local(child.tag) == 'div' else ''
            if re.fullmatch(r'cpt_[IVXLC]+(\.sct_\d+)?', cid):
                walk(child, group_for(cid, child))
            elif re.fullmatch(r'art_\d+', cid):
                if container is None:
                    raise SystemExit(f'article {cid} outside of a chapter')
                n = cid[4:]
                heading = next(text_of(p) for p in child if 'oj-ti-art' in classes(p))
                title = text_of(next(d for d in child if d.get('id') == f'{cid}.tit_1'))
                container.setdefault('controls', []).append(
                    control(f'Art.{n}', 'article', heading, title, markdown(child),
                            f'http://data.europa.eu/eli/reg/2024/1689/art_{n}/oj'))
            else:
                walk(child, container)

    walk(root, None)

    annexes: list[dict] = []
    for div in root.iter(f'{NS}div'):
        aid = div.get('id') or ''
        m = re.fullmatch(r'anx_([IVXLC]+)', aid)
        if not m:
            continue
        tis = [text_of(p) for p in div if local(p.tag) == 'p' and 'oj-doc-ti' in classes(p)]
        label = first_word_cap(tis[0])
        title = tis[1] if len(tis) > 1 else label
        annexes.append(control(f'Annex.{m.group(1)}', 'annex', label, title, markdown(div),
                               f'http://data.europa.eu/eli/reg/2024/1689/anx_{m.group(1)}/oj'))
    groups.append({'id': 'Annexes', 'class': 'annexes', 'title': cfg['annexes'],
                   'controls': annexes})

    return {
        'catalog': {
            'uuid': uuid_for(f'{cfg["key"]}:catalog'),
            'metadata': {
                'title': cfg['title'],
                'published': PUBLISHED,
                'last-modified': LAST_MODIFIED,
                'version': cfg['version'],
                'oscal-version': '1.2.3',
                'links': [{'href': ELI, 'rel': 'canonical'}],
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

    def walk(gs: list[dict]) -> None:
        nonlocal n_groups, n_controls
        for g in gs:
            n_groups += 1
            n_controls += len(g.get('controls', []))
            walk(g.get('groups', []))

    walk(doc['catalog']['groups'])
    return f'{n_groups} groups, {n_controls} controls'


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--en', type=Path, help='local XHTML file (English); default: download')
    ap.add_argument('--de', type=Path, help='local XHTML file (German); default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    for lang in ('en', 'de'):
        src: Path | None = getattr(args, lang)
        raw = src.read_bytes() if src else fetch(lang)
        doc = build(lang, raw)
        size, sha = write(doc, args.out / LANGS[lang]['key'] / 'catalog.json.gz')
        print(f'{LANGS[lang]["key"]}: source sha256 {hashlib.sha256(raw).hexdigest()}, '
              f'{stats(doc)}, {size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
