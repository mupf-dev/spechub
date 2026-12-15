#!/usr/bin/env python3
"""Builds the SpecHub catalog template of the OWASP Secure Coding Practices Quick Reference Guide.

Source: the latest stable English version (`stable-en`, "Stable, February 2023 onwards") of the
guide's checklist on the OWASP project pages, from the project's repository (archived; the
content now also lives in the OWASP Developer Guide):

    https://github.com/OWASP/www-project-secure-coding-practices-quick-reference-guide
    stable-en/02-checklist/05-checklist.md at commit a643255efc757550aad846e6ddf2d905220795ed
    (web: https://owasp.org/www-project-secure-coding-practices-quick-reference-guide/stable-en/02-checklist/05-checklist)

Licence: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0). The catalog
is an adaptation (layout only, wording unchanged) and is shared under the same licence.

Output (deterministic, gzip without timestamp):
    packages/core/templates/catalogs/OWASPSCP/catalog.json.gz

Structure (OSCAL 1.2.3 catalog, ADR-24): the 14 checklist sections are groups (`SCP.2.1`,
class `section`, numbered as in the guide's checklist index 2.1-2.14), the practices are
controls (`SCP.2.1.1`, class `practice`, label `2.1.1`) with the practice as statement. The
guide does not number individual practices; the third number is the position within the
section, assigned in document order. The title of a practice is its text (shortened to the
first 100 characters at a word boundary when longer).

Usage (stdlib only; run with -I):
    python3 -I scripts/build-owasp-scp-template.py [--src FILE] [--out DIR]
Without --src the file is downloaded.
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
from pathlib import Path

REPO = 'OWASP/www-project-secure-coding-practices-quick-reference-guide'
COMMIT = 'a643255efc757550aad846e6ddf2d905220795ed'
PATH = 'stable-en/02-checklist/05-checklist.md'
RAW = f'https://raw.githubusercontent.com/{REPO}/{COMMIT}/{PATH}'
WEB = 'https://owasp.org/www-project-secure-coding-practices-quick-reference-guide/stable-en/02-checklist/05-checklist'
KEY = 'OWASPSCP'
UUID_NS = uuid.UUID('9c41e2b7-6d3a-4f88-b5e0-1a7c3f2d8e64')
# Commit date of the source revision (the project was archived with it).
LAST_MODIFIED = '2024-05-22T06:10:13Z'
SECTIONS = 14


def fetch() -> bytes:
    req = urllib.request.Request(RAW, headers={'User-Agent': 'SpecHub-template-build/1'})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed https URL)
        return res.read()


def unescape(text: str) -> str:
    # Markdown escapes of quotes have no effect on the rendered text.
    return text.replace('\\"', '"').replace("\\'", "'")


def short_title(text: str, limit: int = 100) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit].rsplit(' ', 1)[0].rstrip(' ,;:')
    return cut + ' …'


def parse(md: str) -> list[tuple[str, list[str]]]:
    sections: list[tuple[str, list[str]]] = []
    current: list[str] | None = None
    body = md.split('# Secure Coding Practices Checklist', 1)[1]
    for line in body.split('\n'):
        if line.startswith('## '):
            current = []
            sections.append((line[3:].strip(), current))
        elif line.startswith('- [ ]'):
            if current is None:
                raise SystemExit('practice before the first section')
            current.append(line[5:].strip())
        elif line.strip() in ('', '\\newpage'):
            continue
        elif line.startswith('    ') and current:
            current[-1] += ' ' + line.strip()  # continuation of a wrapped practice
        else:
            raise SystemExit(f'unexpected line {line!r}')
    return sections


def build(raw: bytes) -> dict:
    sections = parse(raw.decode('utf-8'))
    if len(sections) != SECTIONS:
        raise SystemExit(f'expected {SECTIONS} sections, found {len(sections)}')
    groups = []
    for i, (title, practices) in enumerate(sections, 1):
        controls = []
        for j, text in enumerate(practices, 1):
            text = re.sub(r'\s+', ' ', unescape(text)).strip()
            cid = f'SCP.2.{i}.{j}'
            controls.append({
                'id': cid,
                'class': 'practice',
                'title': short_title(text),
                'props': [{'name': 'label', 'value': f'2.{i}.{j}'}],
                'parts': [{'id': f'{cid}_smt', 'name': 'statement', 'prose': text}],
            })
        anchor = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')
        groups.append({
            'id': f'SCP.2.{i}',
            'class': 'section',
            'title': title,
            'props': [{'name': 'label', 'value': f'2.{i}'}],
            'links': [{'href': f'{WEB}#{anchor}', 'rel': 'reference'}],
            'controls': controls,
        })
    return {
        'catalog': {
            'uuid': str(uuid.uuid5(UUID_NS, f'{KEY}:catalog')),
            'metadata': {
                'title': 'OWASP Secure Coding Practices Quick Reference Guide – Checklist',
                'last-modified': LAST_MODIFIED,
                'version': 'Stable (February 2023 onwards), stable-en',
                'oscal-version': '1.2.3',
                'links': [{'href': WEB, 'rel': 'canonical'}],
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


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--src', type=Path, help='local checklist Markdown; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    raw = args.src.read_bytes() if args.src else fetch()
    doc = build(raw)
    size, sha = write(doc, args.out / KEY / 'catalog.json.gz')
    n = sum(len(g['controls']) for g in doc['catalog']['groups'])
    print(f'{KEY}: source sha256 {hashlib.sha256(raw).hexdigest()}, '
          f'{len(doc["catalog"]["groups"])} groups, {n} controls, {size} bytes, sha256 {sha}',
          file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
