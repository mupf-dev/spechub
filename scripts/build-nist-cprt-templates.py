#!/usr/bin/env python3
"""Builds SpecHub catalog templates of NIST frameworks from the NIST Cybersecurity and Privacy
Reference Tool (CPRT) as OSCAL 1.2.3.

Templates:
    NISTCSF2   NIST Cybersecurity Framework (CSF) 2.0 (NIST CSWP 29), CPRT CSF_2_0_0
    NISTSSDF   NIST SP 800-218 Secure Software Development Framework (SSDF) 1.1,
               CPRT SP_800_218_1_1_0
    NISTAIRMF  NIST AI Risk Management Framework 1.0 (NIST AI 100-1) with the AI RMF Playbook,
               CPRT AI_100_1_0_0

Source: the CPRT JSON export of NIST (official machine-readable data of the publications):

    https://csrc.nist.gov/extensions/nudp/services/json/nudp/framework/version/<ID>/export/json?element=all

Licence: works of the U.S. Government, not subject to copyright in the United States
(17 U.S.C. § 105); NIST asks for attribution. The wording is unchanged.

Structure (ADR-24):
    CSF 2.0: functions (`GV`) and categories (`GV.OC`) are groups, subcategories are controls
        (`GV.OC-01`) with the outcome as statement and the implementation examples as
        guidance. Elements withdrawn since CSF 1.1 (kept in CPRT for traceability) are left out;
        informative references are left out.
    SSDF 1.1: practice groups (`PO`) and practices (`PO.1`) are groups, tasks are controls
        (`PO.1.1`) with the task as statement and the notional implementation examples and the
        references as guidance.
    AI RMF 1.0: functions (`GOVERN`) and categories (`GOVERN-1`) are groups, subcategories are
        controls (`GOVERN-1.1`, label `GOVERN 1.1`) with the subcategory as statement and the
        Playbook text (about, suggested actions, transparency and documentation questions) as
        guidance; the Playbook's literature references and resources are left out.
Group descriptions are kept as `overview` parts of the groups.

Usage (stdlib only; run with -I):
    python3 -I scripts/build-nist-cprt-templates.py [--only KEY ...] [--src DIR] [--out DIR]
With --src, the exports are read from DIR/<CPRT ID>.json instead of downloaded.
"""

from __future__ import annotations

import argparse
import collections
import gzip
import hashlib
import io
import json
import re
import sys
import urllib.request
import uuid
from pathlib import Path

CPRT = 'https://csrc.nist.gov/extensions/nudp/services/json/nudp/framework/version/{}/export/json?element=all'
UUID_NS = uuid.UUID('9a4c1e7b-2f3d-4c5e-8b6a-1d0e3f5a7c92')

FRAMEWORKS = {
    'NISTCSF2': {
        'cprt': 'CSF_2_0_0',
        'title': 'NIST Cybersecurity Framework (CSF) 2.0',
        'version': '2.0',
        'published': '2024-02-26T00:00:00Z',
        'canonical': 'https://doi.org/10.6028/NIST.CSWP.29',
    },
    'NISTSSDF': {
        'cprt': 'SP_800_218_1_1_0',
        'title': 'NIST SP 800-218 Secure Software Development Framework (SSDF) Version 1.1',
        'version': '1.1',
        'published': '2022-02-03T00:00:00Z',
        'canonical': 'https://doi.org/10.6028/NIST.SP.800-218',
    },
    'NISTAIRMF': {
        'cprt': 'AI_100_1_0_0',
        'title': 'NIST AI Risk Management Framework (AI RMF 1.0) with Playbook',
        'version': '1.0',
        'published': '2023-01-26T00:00:00Z',
        'canonical': 'https://doi.org/10.6028/NIST.AI.100-1',
    },
}


def fetch(cprt_id: str) -> bytes:
    req = urllib.request.Request(CPRT.format(cprt_id),
                                 headers={'User-Agent': 'SpecHub-template-build/1'})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 (fixed URL)
        return res.read()


def clean(text: str) -> str:
    """Whitespace of the CPRT strings normalised (non-breaking spaces, line breaks)."""
    return re.sub(r'[ \t ]+', ' ', text.replace('\r\n', '\n')).strip()


def short_title(text: str, limit: int = 120) -> str:
    t = clean(text).split('\n')[0]
    if len(t) <= limit:
        return t
    words = t.split()
    out = ''
    for w in words:
        if len(out) + len(w) + 1 > limit - 2:
            break
        out = f'{out} {w}'.strip()
    return out + ' …'


def natural(s: str) -> list:
    return [int(p) if p.isdigit() else p for p in re.split(r'(\d+)', s)]


class Data:
    def __init__(self, raw: bytes):
        d = json.loads(raw)['response']['elements']
        self.doc = d['documents'][0]
        self.els = {e['element_identifier']: e for e in d['elements']}
        self.children: dict[str, list[str]] = collections.defaultdict(list)
        self.refs: dict[str, list[str]] = collections.defaultdict(list)
        own = self.doc['doc_identifier']
        for r in d['relationships']:
            if r['source_doc_identifier'] != own or r['dest_doc_identifier'] != own:
                continue
            if r['relationship_identifier'] == 'projection':
                self.children[r['source_element_identifier']].append(r['dest_element_identifier'])
            elif r['relationship_identifier'] == 'external_reference':
                self.refs[r['source_element_identifier']].append(r['dest_element_identifier'])

    def kids(self, parent: str, etype: str) -> list[dict]:
        out = [self.els[c] for c in self.children.get(parent, [])
               if c in self.els and self.els[c]['element_type'] == etype]
        return sorted(out, key=lambda e: self.sort_key(e['element_identifier']))

    def sort_key(self, ident: str):
        s = self.els.get(f'S-{ident}')
        return (s['title'] if s else '~', natural(ident))

    def roots(self, etype: str) -> list[dict]:
        out = [e for e in self.els.values() if e['element_type'] == etype]
        return sorted(out, key=lambda e: self.sort_key(e['element_identifier']))

    def withdrawn(self, ident: str) -> bool:
        return any(self.els.get(c, {}).get('element_type') == 'withdraw_reason'
                   for c in self.children.get(ident, []))


def overview(gid: str, text: str) -> list[dict]:
    t = clean(text)
    return [{'id': f'{gid}_ovw', 'name': 'overview', 'prose': t}] if t else []


def control(cid: str, label: str, title: str, statement: str, guidance: str, cls: str) -> dict:
    c = {
        'id': cid,
        'class': cls,
        'title': title,
        'props': [{'name': 'label', 'value': label}],
        'parts': [{'id': f'{cid}_smt', 'name': 'statement', 'prose': statement}],
    }
    if guidance:
        c['parts'].append({'id': f'{cid}_gdn', 'name': 'guidance', 'prose': guidance})
    return c


def group(gid: str, label: str, title: str, cls: str, text: str) -> dict:
    g = {'id': gid, 'class': cls, 'title': title, 'props': [{'name': 'label', 'value': label}]}
    parts = overview(gid, text)
    if parts:
        g['parts'] = parts
    return g


def bullet(items: list[str]) -> str:
    return '\n'.join('- ' + clean(t).replace('\n', '\n  ') for t in items)


def build_csf(data: Data) -> list[dict]:
    groups = []
    for fn in data.roots('function'):
        fid = fn['element_identifier']
        g = group(fid, fid, f'{fn["title"].title()} ({fid})', 'function', fn['text'])
        g['groups'] = []
        for cat in data.kids(fid, 'category'):
            cid = cat['element_identifier']
            if data.withdrawn(cid):
                continue
            cg = group(cid, cid, f'{cat["title"]} ({cid})', 'category', cat['text'])
            cg['controls'] = []
            for sub in data.kids(cid, 'subcategory'):
                sid = sub['element_identifier']
                if data.withdrawn(sid):
                    continue
                examples = data.kids(sid, 'implementation_example')
                guidance = ''
                if examples:
                    guidance = '**Implementation examples**\n\n' + bullet(
                        [f'{e["title"]}: {e["text"]}' for e in examples])
                cg['controls'].append(control(sid, sid, short_title(sub['text']),
                                              clean(sub['text']), guidance, 'subcategory'))
            g['groups'].append(cg)
        groups.append(g)
    return groups


def build_ssdf(data: Data) -> list[dict]:
    groups = []
    for pg in data.roots('group'):
        gid = pg['element_identifier']
        g = group(gid, gid, f'{pg["title"]} ({gid})', 'practice-group', pg['text'])
        g['groups'] = []
        for pr in data.kids(gid, 'practice'):
            pid = pr['element_identifier']
            pgp = group(pid, pid, f'{pr["title"]} ({pid})', 'practice', pr['text'])
            pgp['controls'] = []
            for task in data.kids(pid, 'task'):
                tid = task['element_identifier']
                examples = data.kids(tid, 'example')
                refs = sorted((data.els[r] for r in data.refs.get(tid, []) if r in data.els),
                              key=lambda e: e['title'])
                blocks = []
                if examples:
                    blocks.append('**Notional implementation examples**\n\n' + bullet(
                        [f'{e["title"]} {e["text"]}' for e in examples]))
                if refs:
                    blocks.append('**References**\n\n' + bullet(
                        [f'{e["title"]}: {e["text"]}' for e in refs]))
                pgp['controls'].append(control(tid, tid, short_title(task['text']),
                                               clean(task['text']), '\n\n'.join(blocks), 'task'))
            g['groups'].append(pgp)
        groups.append(g)
    return groups


def ai_id(ident: str) -> str:
    return ident.replace(' ', '-')


def ai_sorted(items: list[dict]) -> list[dict]:
    return sorted(items, key=lambda e: natural(e['element_identifier']))


def build_airmf(data: Data) -> list[dict]:
    groups = []
    # CPRT sorts the functions alphabetically; NIST AI 100-1 orders them Govern, Map, Measure,
    # Manage (Figure 5, section 5).
    order = ['GOVERN', 'MAP', 'MEASURE', 'MANAGE']
    functions = sorted(data.roots('function'), key=lambda e: order.index(e['element_identifier']))
    for fn in functions:
        fid = fn['element_identifier']
        g = group(ai_id(fid), fid, fid.title(), 'function', fn['text'])
        g['groups'] = []
        for cat in data.kids(fid, 'category'):
            cid = cat['element_identifier']
            cg = group(ai_id(cid), cid, f'{cid}: {short_title(cat["text"], 100)}', 'category',
                       cat['text'])
            cg['controls'] = []
            for sub in data.kids(cid, 'subcategory'):
                sid = sub['element_identifier']
                blocks = []
                about = [e for e in ai_sorted(data.kids(sid, 'about'))]
                for a in about:
                    blocks.append(clean(a['text']))
                actions = ai_sorted(data.kids(sid, 'suggested_action'))
                if actions:
                    blocks.append('**Suggested actions**\n\n' + bullet([a['text'] for a in actions]))
                docs = ai_sorted(data.kids(sid, 'documentation'))
                if docs:
                    blocks.append('**Transparency and documentation**\n\n' +
                                  bullet([d['text'] for d in docs]))
                cg['controls'].append(control(ai_id(sid), sid, short_title(sub['text']),
                                              clean(sub['text']), '\n\n'.join(blocks),
                                              'subcategory'))
            g['groups'].append(cg)
        groups.append(g)
    return groups


BUILDERS = {'NISTCSF2': build_csf, 'NISTSSDF': build_ssdf, 'NISTAIRMF': build_airmf}


def build(key: str, raw: bytes) -> dict:
    cfg = FRAMEWORKS[key]
    data = Data(raw)
    return {
        'catalog': {
            'uuid': str(uuid.uuid5(UUID_NS, f'{key}:catalog')),
            'metadata': {
                'title': cfg['title'],
                'published': cfg['published'],
                'last-modified': cfg['published'],
                'version': cfg['version'],
                'oscal-version': '1.2.3',
                'links': [{'href': cfg['canonical'], 'rel': 'canonical'},
                          {'href': CPRT.format(cfg['cprt']), 'rel': 'alternate'}],
            },
            'groups': BUILDERS[key](data),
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
    ap.add_argument('--only', action='append', choices=sorted(FRAMEWORKS))
    ap.add_argument('--src', type=Path, help='directory with <CPRT ID>.json; default: download')
    ap.add_argument('--out', type=Path,
                    default=Path(__file__).resolve().parent.parent / 'packages/core/templates/catalogs')
    args = ap.parse_args()
    for key in args.only or sorted(FRAMEWORKS):
        cid = FRAMEWORKS[key]['cprt']
        raw = (args.src / f'{cid}.json').read_bytes() if args.src else fetch(cid)
        doc = build(key, raw)
        size, sha = write(doc, args.out / key / 'catalog.json.gz')
        print(f'{key}: source sha256 {hashlib.sha256(raw).hexdigest()} ({len(raw)} bytes), '
              f'{stats(doc)}, {size} bytes, sha256 {sha}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
