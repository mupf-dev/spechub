#!/usr/bin/env python3
"""Builds SpecHub catalog templates of EU legal acts from the Official Journal (OSCAL 1.2.3).

Acts (template keys, English / German):
    GDPR / DSGVO   Regulation (EU) 2016/679 (General Data Protection Regulation), CELEX 32016R0679
    NIS2 / NIS2DE  Directive (EU) 2022/2555 (NIS 2 Directive), CELEX 32022L2555
    CRA  / CRADE   Regulation (EU) 2024/2847 (Cyber Resilience Act), CELEX 32024R2847

Source: the official Official Journal text (XHTML manifestation) from the Publications Office
of the European Union (Cellar), the same document EUR-Lex serves for the CELEX number:

    http://publications.europa.eu/resource/celex/<CELEX>
    (Accept: application/xhtml+xml, Accept-Language: eng | deu)

EUR-Lex itself blocks automated downloads; Cellar serves the identical OJ document.

Reuse: EU legislation; reuse of the documents is authorised under Commission Decision
2011/833/EU (attribution, no distortion of meaning). Only the legal text of the articles and
annexes is used (recitals, footnotes, signatures and the title page are left out); wording is
unchanged, only the layout is converted to Markdown (paragraphs, points as lists, tables of
the annexes as Markdown tables).

Structure (OSCAL 1.2.3 catalog, ADR-24): chapters are groups (`Ch.III`, class `chapter`),
sections are nested groups (`Ch.III.Sec.2`, class `section`), articles are controls (`Art.13`,
class `article`, label `Article 13`) with the statement part holding the article text; the
annexes are a group `Annexes` with one control per annex (`Annex.III`, class `annex`). For the
Cyber Resilience Act, Annex I (essential cybersecurity requirements) is its own group
`Annex.I` with one group per part (`Annex.I.Part.I`) and one control per requirement
(`Annex.I.Part.I.2.a`, class `requirement`); the lead-in sentence of the requirement is kept
in the statement so that each control reads on its own.

Output (deterministic, gzip without timestamp):
    packages/core/templates/catalogs/<KEY>/catalog.json.gz

Usage (stdlib only; run with -I):
    python3 -I scripts/build-eu-oj-templates.py [--act gdpr|nis2|cra ...] [--src DIR] [--out DIR]
With --src, the documents are read from DIR/<CELEX>.<eng|deu>.xhtml instead of downloaded.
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

NS = '{http://www.w3.org/1999/xhtml}'
UUID_NS = uuid.UUID('0c7f3a52-1d9e-4b6a-8f25-7e3c9b4a1d62')

ACTS: dict[str, dict] = {
    'gdpr': {
        'celex': '32016R0679',
        'eli': 'http://data.europa.eu/eli/reg/2016/679/oj',
        'published': '2016-05-04T00:00:00Z',
        'en': {
            'key': 'GDPR',
            'title': 'Regulation (EU) 2016/679 – General Data Protection Regulation',
            'version': 'OJ L 119, 4.5.2016, p. 1–88',
        },
        'de': {
            'key': 'DSGVO',
            'title': 'Verordnung (EU) 2016/679 – Datenschutz-Grundverordnung',
            'version': 'ABl. L 119 vom 4.5.2016, S. 1–88',
        },
    },
    'nis2': {
        'celex': '32022L2555',
        'eli': 'http://data.europa.eu/eli/dir/2022/2555/oj',
        'published': '2022-12-27T00:00:00Z',
        'en': {
            'key': 'NIS2',
            'title': 'Directive (EU) 2022/2555 – NIS 2 Directive',
            'version': 'OJ L 333, 27.12.2022, p. 80–152',
        },
        'de': {
            'key': 'NIS2DE',
            'title': 'Richtlinie (EU) 2022/2555 – NIS-2-Richtlinie',
            'version': 'ABl. L 333 vom 27.12.2022, S. 80–152',
        },
    },
    'cra': {
        'celex': '32024R2847',
        'eli': 'http://data.europa.eu/eli/reg/2024/2847/oj',
        'published': '2024-11-20T00:00:00Z',
        'requirements_annex': 'I',
        'en': {
            'key': 'CRA',
            'title': 'Regulation (EU) 2024/2847 – Cyber Resilience Act',
            'version': 'OJ L, 2024/2847, 20.11.2024',
        },
        'de': {
            'key': 'CRADE',
            'title': 'Verordnung (EU) 2024/2847 – Cyberresilienz-Verordnung',
            'version': 'ABl. L, 2024/2847, 20.11.2024',
        },
    },
}
LANG = {
    'en': {'accept': 'eng', 'annexes': 'Annexes', 'file': 'eng'},
    'de': {'accept': 'deu', 'annexes': 'Anhänge', 'file': 'deu'},
}


def fetch(celex: str, lang: str) -> bytes:
    req = urllib.request.Request(
        f'http://publications.europa.eu/resource/celex/{celex}',
        headers={
            'Accept': 'application/xhtml+xml',
            'Accept-Language': LANG[lang]['accept'],
            'User-Agent': 'SpecHub-template-build/1',
        },
    )
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed URL)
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


SKIP_P = {'oj-ti-art', 'oj-sti-art', 'oj-doc-ti', 'oj-ti-section-1', 'oj-ti-section-2'}


def blocks(el: ET.Element, depth: int = 0) -> list[str]:
    """Markdown blocks of the content of `el` (paragraphs, point lists, tables)."""
    out: list[str] = []
    for child in el:
        tag = local(child.tag)
        cls = classes(child)
        if tag == 'p':
            if cls & SKIP_P:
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
            if 'oj-table' in cls:
                out.append(grid_table(child))
            else:
                out.extend(point_list(child, depth))
        elif tag == 'div':
            if 'eli-title' in cls:
                continue
            out.extend(blocks(child, depth))
        elif tag == 'hr':
            continue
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


def cell_text(td: ET.Element) -> str:
    """Inline text of a table cell: list items and paragraphs joined by `<br>`."""
    parts: list[str] = []
    for b in blocks(td):
        for line in b.split('\n'):
            line = line.strip()
            if line.startswith('- '):
                line = line[2:]
            if line:
                parts.append(line)
    return ' <br> '.join(parts).replace('|', '\\|')


def grid_table(table: ET.Element) -> str:
    """An OJ data table (class `oj-table`) as a Markdown pipe table; row spans become empty
    cells below the spanning cell."""
    rows: list[list[str]] = []
    pending: dict[int, int] = {}  # column -> remaining rows covered by a rowspan
    for tr in direct_rows(table):
        row: list[str] = []
        col = 0
        tds = [c for c in tr if local(c.tag) == 'td']
        it = iter(tds)
        while True:
            if pending.get(col, 0) > 0:
                pending[col] -= 1
                row.append('')
                col += 1
                continue
            td = next(it, None)
            if td is None:
                break
            span = int(td.get('rowspan') or '1')
            if span > 1:
                pending[col] = span - 1
            colspan = int(td.get('colspan') or '1')
            row.append(cell_text(td))
            row.extend([''] * (colspan - 1))
            col += colspan
        while pending.get(col, 0) > 0:  # spans at the end of the row
            pending[col] -= 1
            row.append('')
            col += 1
        rows.append(row)
    width = max(len(r) for r in rows)
    rows = [r + [''] * (width - len(r)) for r in rows]
    header = rows[0] if any(
        'oj-tbl-hdr' in classes(p) for p in direct_rows_first_cells(table)) else [''] * width
    body = rows[1:] if header is rows[0] else rows
    lines = ['| ' + ' | '.join(header) + ' |', '|' + '---|' * width]
    lines += ['| ' + ' | '.join(r) + ' |' for r in body]
    return '\n'.join(re.sub(r'\|  (?=\|)', '| ', line) for line in lines)


def direct_rows_first_cells(table: ET.Element):
    for tr in direct_rows(table):
        for td in tr:
            yield from (p for p in td if local(p.tag) == 'p')
        return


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


def marker_of(s: str) -> str:
    """`(2)` -> `2`, `(a)` -> `a`."""
    return s.strip().strip('()').rstrip('.')


def requirements_annex(div: ET.Element, roman: str, eli: str) -> dict:
    """Annex with essential requirements (CRA Annex I): one group per part, one control per
    numbered requirement or lettered point; lead-in sentences stay in the statement."""
    tis = [text_of(p) for p in div if local(p.tag) == 'p' and 'oj-doc-ti' in classes(p)]
    annex_label = first_word_cap(tis[0])
    group = {'id': f'Annex.{roman}', 'class': 'annex', 'title': tis[1],
             'props': [{'name': 'label', 'value': annex_label}], 'groups': []}
    href = f'{eli[:-3]}/anx_{roman}/oj'
    part: dict | None = None
    lead = ''
    for child in div:
        tag = local(child.tag)
        cls = classes(child)
        if tag == 'p' and 'oj-ti-grseq-1' in cls:
            title = text_of(child)
            m = re.match(r'^(\S+ [IVX]+)\s+(.*)$', title)
            if not m:
                raise SystemExit(f'unexpected part heading {title!r}')
            part_label = m.group(1)
            pid = f'Annex.{roman}.Part.{part_label.split()[1]}'
            part = {'id': pid, 'class': 'part', 'title': m.group(2),
                    'props': [{'name': 'label', 'value': f'{annex_label} {part_label}'}],
                    'controls': []}
            group['groups'].append(part)
            lead = ''
        elif tag == 'p' and 'oj-normal' in cls:
            lead = text_of(child)
        elif tag == 'table' and part is not None:
            for tr in direct_rows(child):
                tds = [c for c in tr if local(c.tag) == 'td']
                marker = text_of(tds[-2])
                cell = tds[-1]
                plabel = part['props'][0]['value']
                num = marker_of(marker)
                subtables = [t for t in cell if local(t.tag) == 'table']
                if subtables:
                    intro = norm(' '.join(text_of(c) for c in cell if local(c.tag) != 'table'))
                    for st in subtables:
                        for sr in direct_rows(st):
                            sds = [c for c in sr if local(c.tag) == 'td']
                            sm = text_of(sds[-2])
                            body = markdown(sds[-1])
                            stmt = '\n\n'.join(x for x in (lead, f'- {marker} {intro}\n  - {sm} {body}') if x)
                            part['controls'].append(control(
                                f'{part["id"]}.{num}.{marker_of(sm)}', 'requirement',
                                f'{plabel} {marker}{sm}', f'{marker}{sm}', stmt, href))
                else:
                    body = markdown(cell) or norm(''.join(cell.itertext()))
                    stmt = '\n\n'.join(x for x in (lead, f'- {marker} {body}') if x)
                    part['controls'].append(control(
                        f'{part["id"]}.{num}', 'requirement', f'{plabel} {marker}', marker,
                        stmt, href))
    # Titles: the first words of the requirement are more useful than the bare marker.
    for p in group['groups']:
        for c in p['controls']:
            last = c['parts'][0]['prose'].split('\n')[-1].strip()
            last = re.sub(r'^-\s*\(?\w+[.)]\s*', '', last)
            words = last.split()
            c['title'] = ' '.join(words[:12]) + (' …' if len(words) > 12 else '')
    return group


def build(act: str, lang: str, raw: bytes) -> dict:
    spec = ACTS[act]
    cfg = spec[lang]
    eli = spec['eli']
    base = eli[:-3]  # without '/oj'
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
            by_id[chapter].setdefault('groups', []).append(g)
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
                            f'{base}/art_{n}/oj'))
            else:
                walk(child, container)

    walk(root, None)

    annexes: list[dict] = []
    for div in root.iter(f'{NS}div'):
        aid = div.get('id') or ''
        m = re.fullmatch(r'anx_([IVXLC]+)', aid)
        if not m:
            continue
        roman = m.group(1)
        if spec.get('requirements_annex') == roman:
            groups.append(requirements_annex(div, roman, eli))
            continue
        tis = [text_of(p) for p in div if local(p.tag) == 'p' and 'oj-doc-ti' in classes(p)]
        label = first_word_cap(tis[0])
        title = tis[1] if len(tis) > 1 else label
        annexes.append(control(f'Annex.{roman}', 'annex', label, title, markdown(div),
                               f'{base}/anx_{roman}/oj'))
    if annexes:
        groups.append({'id': 'Annexes', 'class': 'annexes', 'title': LANG[lang]['annexes'],
                       'controls': annexes})

    return {
        'catalog': {
            'uuid': uuid_for(f'{cfg["key"]}:catalog'),
            'metadata': {
                'title': cfg['title'],
                'published': spec['published'],
                # Fixed so that the build is reproducible; the text is the OJ publication.
                'last-modified': spec['published'],
                'version': cfg['version'],
                'oscal-version': '1.2.3',
                'links': [{'href': eli, 'rel': 'canonical'}],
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
    ap.add_argument('--act', action='append', choices=sorted(ACTS),
                    help='act to build (repeatable); default: all')
    ap.add_argument('--src', type=Path,
                    help='directory with <CELEX>.<eng|deu>.xhtml; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    for act in args.act or sorted(ACTS):
        spec = ACTS[act]
        for lang in ('en', 'de'):
            if args.src:
                raw = (args.src / f'{spec["celex"]}.{LANG[lang]["file"]}.xhtml').read_bytes()
            else:
                raw = fetch(spec['celex'], lang)
            doc = build(act, lang, raw)
            key = spec[lang]['key']
            size, sha = write(doc, args.out / key / 'catalog.json.gz')
            print(f'{key}: source sha256 {hashlib.sha256(raw).hexdigest()} ({len(raw)} bytes), '
                  f'{stats(doc)}, {size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
