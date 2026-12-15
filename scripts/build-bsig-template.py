#!/usr/bin/env python3
"""Builds the SpecHub catalog template BSIG2025 (BSI-Gesetz as amended by the NIS-2-Umsetzungs-
und Cybersicherheitsstärkungsgesetz) as OSCAL 1.2.3.

Source: the consolidated XML of the Federal Ministry of Justice on gesetze-im-internet.de
(juris), the official free online publication of federal law:

    https://www.gesetze-im-internet.de/bsig_2025/xml.zip

The BSIG 2025 was enacted as Article 1 of the NIS-2-Umsetzungs- und
Cybersicherheitsstärkungsgesetz of 2 December 2025 (BGBl. 2025 I Nr. 301) and entered into force
on 6 December 2025. Only the text promulgated in the Bundesgesetzblatt is authentic.

Reuse: German statutes are official works without copyright (§ 5 (1) UrhG). The wording is
unchanged; only the layout is converted to Markdown (paragraphs, numbered lists, the tables of
the annexes as Markdown tables). juris footnotes of a section become its guidance.

Structure (ADR-24): parts and chapters are groups (`Teil.3`, `Teil.3.Kap.2`, classes `part`,
`chapter`), sections are controls (`Par.30`, class `section`, label `§ 30`) with the text as
statement; the annexes are controls (`Anlage.1`, class `annex`) in the group `Anlagen`. A
section number that occurs twice in the consolidated text gets the suffix `-2` in its ID
(label unchanged).

Usage (stdlib only; run with -I):
    python3 -I scripts/build-bsig-template.py [--zip FILE] [--out DIR]
Without --zip the archive is downloaded.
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

URL = 'https://www.gesetze-im-internet.de/bsig_2025/xml.zip'
HTML = 'https://www.gesetze-im-internet.de/bsig_2025/'
KEY = 'BSIG2025'
UUID_NS = uuid.UUID('5d1e2f7a-3c4b-4e8d-9a6f-0b2c8d4e6f19')


def fetch() -> bytes:
    req = urllib.request.Request(URL, headers={'User-Agent': 'SpecHub-template-build/1'})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed URL)
        return res.read()


def norm(text: str) -> str:
    return re.sub(r'\s+', ' ', text).strip()


def inline(el: ET.Element) -> str:
    """Inline text of an element with bold and line breaks (table cells, titles)."""
    out = [el.text or '']
    for child in el:
        if child.tag == 'noindex':
            pass
        elif child.tag == 'BR':
            out.append(' ')
        elif child.tag == 'B':
            t = norm(''.join(child.itertext()))
            out.append(f'**{t}**' if t else '')
        else:
            out.append(inline(child))
        out.append(child.tail or '')
    return norm(''.join(out))


def content(el: ET.Element, depth: int = 0) -> list[str]:
    """Markdown blocks of a P/DD/LA element: running text, lists and tables in order."""
    blocks: list[str] = []
    buf: list[str] = [el.text or '']

    def flush() -> None:
        t = norm(''.join(buf))
        if t:
            blocks.append(t)
        buf.clear()

    for child in el:
        if child.tag == 'DL':
            flush()
            blocks.append('\n'.join(dl(child, depth)))
        elif child.tag == 'table':
            flush()
            blocks.append(table(child))
        elif child.tag in ('LA', 'P', 'DD'):
            flush()
            blocks.extend(content(child, depth))
        elif child.tag == 'noindex':
            pass
        elif child.tag == 'BR':
            buf.append(' ')
        elif child.tag == 'B':
            t = norm(''.join(child.itertext()))
            buf.append(f'**{t}**' if t else '')
        else:
            buf.append(inline(child))
        buf.append(child.tail or '')
    flush()
    return blocks


def dl(el: ET.Element, depth: int) -> list[str]:
    """A definition list (`1.`, `a)`, `aa)`) as a Markdown list, two spaces per level."""
    lines: list[str] = []
    indent = '  ' * depth
    marker = ''
    for child in el:
        if child.tag == 'DT':
            marker = norm(''.join(child.itertext()))
        elif child.tag == 'DD':
            parts = content(child, depth + 1)
            first = parts[0] if parts and not parts[0].lstrip().startswith('- ') else ''
            rest = parts[1:] if first else parts
            lines.append(f'{indent}- {marker} {first}'.rstrip())
            for p in rest:
                if p.lstrip().startswith('- '):
                    lines.append(p)
                else:
                    lines.append(f'{indent}  ' + p.replace('\n', f'\n{indent}  '))
    return lines


def cell(entry: ET.Element) -> str:
    return inline(entry).replace('|', '\\|')


def table(el: ET.Element) -> str:
    rows: list[list[str]] = []
    head_rows = 0
    for part in el.iter():
        if part.tag in ('thead', 'tbody'):
            for row in part:
                if row.tag == 'row':
                    rows.append([cell(e) for e in row if e.tag == 'entry'])
                    if part.tag == 'thead':
                        head_rows += 1
    width = max(len(r) for r in rows)
    rows = [r + [''] * (width - len(r)) for r in rows]
    # The annexes have two header rows (column letters, column names): the last one is the header.
    header = rows[head_rows - 1] if head_rows else [''] * width
    body = rows[head_rows:]
    lines = ['| ' + ' | '.join(header) + ' |', '|' + '---|' * width]
    lines += ['| ' + ' | '.join(r) + ' |' for r in body]
    return '\n'.join(re.sub(r'\|  (?=\|)', '| ', line) for line in lines)


def text_md(norm_el: ET.Element) -> str:
    c = norm_el.find('./textdaten/text/Content')
    if c is None:
        return ''
    blocks: list[str] = []
    for p in c:
        if p.tag == 'P':
            blocks.extend(b for b in content(p) if b)
    return re.sub(r'[ ]+\n', '\n', '\n\n'.join(blocks))


def footnotes_md(norm_el: ET.Element) -> str:
    f = norm_el.find('./textdaten/fussnoten/Content')
    if f is None:
        return ''
    return norm(''.join(f.itertext()))


def uuid_for(name: str) -> str:
    return str(uuid.uuid5(UUID_NS, name))


def build(raw_zip: bytes) -> tuple[dict, bytes]:
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as z:
        names = [n for n in z.namelist() if n.endswith('.xml')]
        if len(names) != 1:
            raise SystemExit(f'expected one XML file, got {names}')
        xml = z.read(names[0])
    root = ET.parse(io.BytesIO(xml)).getroot()
    norms = root.findall('norm')
    head = norms[0].find('metadaten')
    stand = [norm(s.text or '') for s in head.findall('standangabe/standkommentar')]
    built = root.get('builddate') or ''
    groups: list[dict] = []
    by_code: dict[str, dict] = {}
    current: dict | None = None
    annexes: list[dict] = []
    seen: dict[str, int] = {}
    for n in norms[1:]:
        meta = n.find('metadaten')
        ge = meta.find('gliederungseinheit')
        if ge is not None:
            code = ge.findtext('gliederungskennzahl')
            bez = norm(ge.findtext('gliederungsbez') or '')
            title = norm(ge.findtext('gliederungstitel') or '')
            kind, num = bez.split()
            if len(code) == 3:
                g = {'id': f'Teil.{num}', 'class': 'part', 'title': title,
                     'props': [{'name': 'label', 'value': bez}]}
                groups.append(g)
            else:
                parent = by_code[code[:-3]]
                g = {'id': f'{parent["id"]}.Kap.{num}', 'class': 'chapter', 'title': title,
                     'props': [{'name': 'label', 'value': bez}]}
                parent.setdefault('groups', []).append(g)
            if kind not in ('Teil', 'Kapitel'):
                raise SystemExit(f'unexpected structure {bez}')
            by_code[code] = g
            current = g
            continue
        enbez = norm(meta.findtext('enbez') or '')
        if not enbez or enbez == 'Inhaltsübersicht':
            continue
        title_el = meta.find('titel')
        title = norm(''.join(title_el.itertext())) if title_el is not None else enbez
        statement = text_md(n)
        guidance = footnotes_md(n)
        m = re.fullmatch(r'§ (\d+[a-z]?)', enbez)
        a = re.fullmatch(r'Anlage (\d+)', enbez)
        if m:
            base = f'Par.{m.group(1)}'
            seen[base] = seen.get(base, 0) + 1
            cid = base if seen[base] == 1 else f'{base}-{seen[base]}'
            cls = 'section'
            href = f'{HTML}__{m.group(1)}.html'
        elif a:
            cid = f'Anlage.{a.group(1)}'
            cls = 'annex'
            href = f'{HTML}anlage_{a.group(1)}.html'
        else:
            raise SystemExit(f'unexpected norm {enbez!r}')
        ctl = {
            'id': cid,
            'class': cls,
            'title': title,
            'props': [{'name': 'label', 'value': enbez}],
            'links': [{'href': href, 'rel': 'reference'}],
            'parts': [{'id': f'{cid}_smt', 'name': 'statement', 'prose': statement}],
        }
        if guidance:
            ctl['parts'].append({'id': f'{cid}_gdn', 'name': 'guidance', 'prose': guidance})
        if cls == 'annex':
            annexes.append(ctl)
        else:
            if current is None:
                raise SystemExit(f'{enbez} outside of a part')
            current.setdefault('controls', []).append(ctl)
    groups.append({'id': 'Anlagen', 'class': 'annexes', 'title': 'Anlagen',
                   'controls': annexes})
    published = f'{built[:4]}-{built[4:6]}-{built[6:8]}T00:00:00Z'
    doc = {
        'catalog': {
            'uuid': uuid_for(f'{KEY}:catalog'),
            'metadata': {
                'title': 'BSI-Gesetz (BSIG) – Gesetz über das Bundesamt für Sicherheit in der '
                         'Informationstechnik und über die Sicherheit in der Informationstechnik '
                         'von Einrichtungen',
                # Date of the act (Ausfertigung); last-modified is the data date of the source.
                'published': '2025-12-02T00:00:00Z',
                'last-modified': published,
                'version': '; '.join(stand[:1]) or built,
                'oscal-version': '1.2.3',
                'links': [{'href': HTML, 'rel': 'canonical'}],
            },
            'groups': groups,
        }
    }
    return doc, xml


def write(doc: dict, path: Path) -> tuple[int, str]:
    data = (json.dumps(doc, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    path.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=buf, compresslevel=9, mtime=0) as gz:
        gz.write(data)
    path.write_bytes(buf.getvalue())
    return len(data), hashlib.sha256(data).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--zip', type=Path, help='local xml.zip; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    raw = args.zip.read_bytes() if args.zip else fetch()
    doc, xml = build(raw)
    n_groups = n_controls = 0

    def walk(gs: list[dict]) -> None:
        nonlocal n_groups, n_controls
        for g in gs:
            n_groups += 1
            n_controls += len(g.get('controls', []))
            walk(g.get('groups', []))

    walk(doc['catalog']['groups'])
    size, sha = write(doc, args.out / KEY / 'catalog.json.gz')
    print(f'{KEY}: zip sha256 {hashlib.sha256(raw).hexdigest()} ({len(raw)} bytes), xml sha256 '
          f'{hashlib.sha256(xml).hexdigest()} ({len(xml)} bytes), {n_groups} groups, '
          f'{n_controls} controls, {size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
