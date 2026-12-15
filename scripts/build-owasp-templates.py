#!/usr/bin/env python3
"""Builds the SpecHub catalog templates of OWASP projects as OSCAL 1.2.3.

Templates:
    OWASPASVS   OWASP Application Security Verification Standard 5.0.0 (release v5.0.0_release,
                official JSON export of the release)
    OWASPLLM10  OWASP Top 10 for LLM Applications 2025 (Markdown sources of the 2025 list in the
                project repository, pinned commit)

Sources (official OWASP repositories on GitHub):
    https://github.com/OWASP/ASVS/releases/download/v5.0.0_release/OWASP_Application_Security_Verification_Standard_5.0.0_en.json
    https://raw.githubusercontent.com/OWASP/www-project-top-10-for-large-language-model-applications/<commit>/2_0_vulns/LLM01_PromptInjection.md (…LLM10)

Licence: both projects are licensed under Creative Commons Attribution-ShareAlike 4.0
International (CC BY-SA 4.0). Changes: the content is converted to OSCAL (structure only);
the text is unchanged. The generated catalogs are licensed under CC BY-SA 4.0 as well.

Structure (ADR-24):
    ASVS: chapters (`V1`) and sections (`V1.1`) are groups, requirements are controls
        (`V1.1.1`) with the requirement as statement and the level as prop `level` (1, 2, 3).
    LLM Top 10: one group `LLM-Top-10-2025`, one control per risk (`LLM01`, label
        `LLM01:2025`) with the description as statement and the remaining sections (common
        examples, prevention and mitigation strategies, example attack scenarios, reference
        links, related frameworks) as guidance (Markdown as in the source).

Usage (stdlib only; run with -I):
    python3 -I scripts/build-owasp-templates.py [--only KEY ...] [--src DIR] [--out DIR]
With --src, the files are read from DIR (ASVS JSON under its release file name, the LLM
Markdown files under their names) instead of downloaded.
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

UUID_NS = uuid.UUID('3e8b5c2a-7d1f-4a96-b0c4-5f2e9a1d8c73')

ASVS_FILE = 'OWASP_Application_Security_Verification_Standard_5.0.0_en.json'
ASVS_URL = f'https://github.com/OWASP/ASVS/releases/download/v5.0.0_release/{ASVS_FILE}'
ASVS_HOME = 'https://owasp.org/www-project-application-security-verification-standard/'

LLM_COMMIT = '99f4395589bdbd120ae961f9cd179e79d7f9b27f'
LLM_RAW = ('https://raw.githubusercontent.com/OWASP/'
           f'www-project-top-10-for-large-language-model-applications/{LLM_COMMIT}/2_0_vulns/')
LLM_BLOB = ('https://github.com/OWASP/www-project-top-10-for-large-language-model-applications/'
            f'blob/{LLM_COMMIT}/2_0_vulns/')
LLM_HOME = 'https://genai.owasp.org/llm-top-10/'
LLM_FILES = [
    'LLM01_PromptInjection', 'LLM02_SensitiveInformationDisclosure', 'LLM03_SupplyChain',
    'LLM04_DataModelPoisoning', 'LLM05_ImproperOutputHandling', 'LLM06_ExcessiveAgency',
    'LLM07_SystemPromptLeakage', 'LLM08_VectorAndEmbeddingWeaknesses', 'LLM09_Misinformation',
    'LLM10_UnboundedConsumption',
]


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={'User-Agent': 'SpecHub-template-build/1'})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed URLs)
        return res.read()


def short_title(text: str, limit: int = 120) -> str:
    t = re.sub(r'\s+', ' ', text).strip()
    if len(t) <= limit:
        return t
    out = ''
    for w in t.split():
        if len(out) + len(w) + 1 > limit - 2:
            break
        out = f'{out} {w}'.strip()
    return out + ' …'


def catalog(key: str, title: str, version: str, published: str, links: list[dict],
            groups: list[dict]) -> dict:
    return {
        'catalog': {
            'uuid': str(uuid.uuid5(UUID_NS, f'{key}:catalog')),
            'metadata': {
                'title': title,
                'published': published,
                'last-modified': published,
                'version': version,
                'oscal-version': '1.2.3',
                'links': links,
            },
            'groups': groups,
        }
    }


def build_asvs(raw: bytes) -> dict:
    d = json.loads(raw)
    groups = []
    for ch in d['Requirements']:
        cid = ch['Shortcode']
        g = {'id': cid, 'class': 'chapter', 'title': ch['Name'],
             'props': [{'name': 'label', 'value': cid}], 'groups': []}
        for sec in ch['Items']:
            sid = sec['Shortcode']
            sg = {'id': sid, 'class': 'section', 'title': sec['Name'],
                  'props': [{'name': 'label', 'value': sid}], 'controls': []}
            for req in sec['Items']:
                rid = req['Shortcode']
                text = req['Description'].strip()
                sg['controls'].append({
                    'id': rid,
                    'class': 'requirement',
                    'title': short_title(text),
                    'props': [{'name': 'label', 'value': rid},
                              {'name': 'level', 'value': str(req['L'])}],
                    'parts': [{'id': f'{rid}_smt', 'name': 'statement', 'prose': text}],
                })
            g['groups'].append(sg)
        groups.append(g)
    return catalog('OWASPASVS', f'OWASP Application Security Verification Standard {d["Version"]}',
                   d['Version'], '2025-05-30T00:00:00Z',
                   [{'href': ASVS_HOME, 'rel': 'canonical'},
                    {'href': ASVS_URL, 'rel': 'alternate'}], groups)


def sections(md: str) -> tuple[str, str, list[tuple[str, str]]]:
    """(H2 heading, preamble, [(H3 heading, body)])."""
    lines = md.replace('\r\n', '\n').split('\n')
    h2 = ''
    out: list[tuple[str, list[str]]] = []
    pre: list[str] = []
    for line in lines:
        if line.startswith('## ') and not h2:
            h2 = line[3:].strip()
        elif line.startswith('### '):
            out.append((line[4:].strip(), []))
        elif out:
            out[-1][1].append(line)
        else:
            pre.append(line)
    return h2, '\n'.join(pre).strip(), [(h, '\n'.join(b).strip()) for h, b in out]


def tidy(md: str) -> str:
    """Trailing spaces removed and blank-line runs collapsed; the text itself is unchanged."""
    md = re.sub(r'[ \t]+\n', '\n', md)
    return re.sub(r'\n{3,}', '\n\n', md).strip()


def build_llm(files: dict[str, bytes]) -> dict:
    controls = []
    for name in LLM_FILES:
        h2, pre, secs = sections(files[name].decode('utf-8'))
        m = re.fullmatch(r'(LLM\d\d):2025 (.+)', h2)
        if not m:
            raise SystemExit(f'{name}: unexpected heading {h2!r}')
        cid, title = m.groups()
        desc = next((b for h, b in secs if h == 'Description'), None)
        if desc is None:
            raise SystemExit(f'{name}: no Description section')
        rest = [f'### {h}\n\n{b}' for h, b in secs if h != 'Description']
        if pre:
            raise SystemExit(f'{name}: text before the first section')
        controls.append({
            'id': cid,
            'class': 'risk',
            'title': title,
            'props': [{'name': 'label', 'value': f'{cid}:2025'}],
            'links': [{'href': f'{LLM_BLOB}{name}.md', 'rel': 'reference'}],
            'parts': [
                {'id': f'{cid}_smt', 'name': 'statement', 'prose': tidy(desc)},
                {'id': f'{cid}_gdn', 'name': 'guidance', 'prose': tidy('\n\n'.join(rest))},
            ],
        })
    groups = [{'id': 'LLM-Top-10-2025', 'class': 'list',
               'title': 'OWASP Top 10 for LLM Applications 2025', 'controls': controls}]
    return catalog('OWASPLLM10', 'OWASP Top 10 for LLM Applications 2025', '2025',
                   '2024-11-18T00:00:00Z',
                   [{'href': LLM_HOME, 'rel': 'canonical'},
                    {'href': f'{LLM_BLOB}', 'rel': 'alternate'}], groups)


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
    ap.add_argument('--only', action='append', choices=['OWASPASVS', 'OWASPLLM10'])
    ap.add_argument('--src', type=Path, help='directory with the source files; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    only = args.only or ['OWASPASVS', 'OWASPLLM10']
    if 'OWASPASVS' in only:
        raw = (args.src / ASVS_FILE).read_bytes() if args.src else fetch(ASVS_URL)
        doc = build_asvs(raw)
        size, sha = write(doc, args.out / 'OWASPASVS' / 'catalog.json.gz')
        print(f'OWASPASVS: source sha256 {hashlib.sha256(raw).hexdigest()} ({len(raw)} bytes), '
              f'{stats(doc)}, {size} bytes, sha256 {sha}', file=sys.stderr)
    if 'OWASPLLM10' in only:
        files = {}
        for name in LLM_FILES:
            files[name] = ((args.src / f'{name}.md').read_bytes() if args.src
                           else fetch(f'{LLM_RAW}{name}.md'))
            print(f'  {name}.md sha256 {hashlib.sha256(files[name]).hexdigest()} '
                  f'({len(files[name])} bytes)', file=sys.stderr)
        doc = build_llm(files)
        size, sha = write(doc, args.out / 'OWASPLLM10' / 'catalog.json.gz')
        print(f'OWASPLLM10: {stats(doc)}, {size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
