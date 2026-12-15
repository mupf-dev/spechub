import { describe, expect, it } from 'vitest';
import { ApiError, filenameFromDisposition } from '../src/api/client';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import {
  checkOscalFile,
  controlsWithText,
  exportConflictControls,
  exportFilename,
  formatBytes,
  importKey,
  importTargetExists,
  languageLabel,
  licenceShort,
  OSCAL_MAX_BYTES,
  openUpdateDraft,
  parseUpdateStatus,
  sortTemplates,
  updateStatusLabel,
} from '../src/lib/catalog-io';

describe('OSCAL import helpers', () => {
  it('checks the chosen file before uploading', () => {
    expect(checkOscalFile({ name: 'nist.json', size: 10_000_000 })).toBeNull();
    expect(checkOscalFile({ name: 'catalog', size: 10, type: 'application/json' })).toBeNull();
    expect(checkOscalFile({ name: 'x.json', size: 0 })).toBe('catalogImport.file.empty');
    expect(checkOscalFile({ name: 'x.json', size: OSCAL_MAX_BYTES + 1 })).toBe(
      'catalogImport.file.tooLarge',
    );
    expect(checkOscalFile({ name: 'x.xml', size: 10, type: 'text/xml' })).toBe(
      'catalogImport.file.notJson',
    );
  });

  it('formats sizes', () => {
    expect(formatBytes(512, 'en-GB')).toBe('512 B');
    expect(formatBytes(1536, 'en-GB')).toBe('1.5 KB');
    expect(formatBytes(1536, 'de-DE')).toBe('1,5 KB');
    expect(formatBytes(10 * 1024 * 1024, 'en-GB')).toBe('10 MB');
    expect(formatBytes(OSCAL_MAX_BYTES, 'en-GB')).toBe('64 MB');
  });

  it('uses the typed key or the suggestion and knows existing catalogs', () => {
    expect(importKey('', 'NIST')).toBe('NIST');
    expect(importKey(' gs ', 'NIST')).toBe('GS');
    expect(importTargetExists('GS', [{ key: 'GS' }, { key: 'X1' }])).toBe(true);
    expect(importTargetExists('NIST', [{ key: 'GS' }])).toBe(false);
  });
});

describe('update source status', () => {
  it('parses every lastStatus form of the server', () => {
    expect(parseUpdateStatus(null)).toBeNull();
    expect(parseUpdateStatus('')).toBeNull();
    expect(parseUpdateStatus('unchanged')).toEqual({ kind: 'unchanged' });
    expect(parseUpdateStatus('unchanged content')).toEqual({ kind: 'unchangedContent' });
    expect(parseUpdateStatus('draft revision 4 created')).toEqual({ kind: 'created', revision: 4 });
    expect(parseUpdateStatus('pending: update draft revision 3 is still open')).toEqual({
      kind: 'pending',
      revision: 3,
    });
    expect(parseUpdateStatus('pending: something')).toEqual({ kind: 'pending', revision: null });
    expect(parseUpdateStatus('error: HTTP 404')).toEqual({ kind: 'error', detail: 'HTTP 404' });
    expect(parseUpdateStatus('whatever')).toEqual({ kind: 'other', detail: 'whatever' });
  });

  it('labels the status in the UI language', () => {
    expect(updateStatusLabel({ kind: 'created', revision: 4 })).toBe('Entwurf r4 angelegt');
    expect(updateStatusLabel({ kind: 'error', detail: 'HTTP 404' })).toBe('Fehler: HTTP 404');
    expect(updateStatusLabel({ kind: 'other', detail: 'x' })).toBe('x');
  });

  it('finds the open update draft of the system actor', () => {
    const revs = [
      { number: 1, status: 'approved', authorKind: 'human' },
      { number: 2, status: 'rejected', authorKind: 'system' },
      { number: 3, status: 'draft', authorKind: 'system' },
    ] as const;
    expect(openUpdateDraft([...revs])?.number).toBe(3);
    expect(openUpdateDraft([revs[0], { number: 2, status: 'draft', authorKind: 'human' }])).toBe(
      null,
    );
    expect(
      openUpdateDraft([{ number: 5, status: 'in_review', authorKind: 'system' }])?.number,
    ).toBe(5);
  });
});

describe('catalog export', () => {
  it('reads the licensed-text conflict of a template export', () => {
    const conflict = new ApiError(409, {
      code: 'CONFLICT',
      detail: 'text-restricted',
      details: { controls: ['A.5.1', 'A.5.2'] },
    });
    expect(exportConflictControls(conflict)).toEqual(['A.5.1', 'A.5.2']);
    expect(exportConflictControls(new ApiError(409, { code: 'CONFLICT' }))).toEqual([]);
    expect(exportConflictControls(new ApiError(404, { code: 'NOT_FOUND' }))).toBeNull();
    expect(exportConflictControls(new Error('x'))).toBeNull();
    expect(exportConflictControls(null)).toBeNull();
  });

  it('names the downloaded file', () => {
    expect(filenameFromDisposition('attachment; filename="NIST-r2.oscal.json"')).toBe(
      'NIST-r2.oscal.json',
    );
    expect(filenameFromDisposition('attachment; filename=GS-r1.md')).toBe('GS-r1.md');
    expect(filenameFromDisposition(null)).toBeNull();
    expect(exportFilename(null, 'GS', 3, 'markdown')).toBe('GS-r3.md');
    expect(exportFilename(null, 'GS', 3, 'oscal')).toBe('GS-r3.oscal.json');
    expect(exportFilename('X.json', 'GS', 3, 'oscal')).toBe('X.json');
  });
});

describe('licensed text', () => {
  it('lists the controls whose statement or guidance would leave with a template', () => {
    expect(
      controlsWithText([
        { id: 'a', statement: ' ', guidance: '' },
        { id: 'b', statement: 'Text', guidance: '' },
        { id: 'c', statement: '', guidance: 'Hinweis' },
      ]),
    ).toEqual(['b', 'c']);
  });
});

describe('template gallery', () => {
  it('shortens licences, orders templates and labels languages', () => {
    expect(licenceShort('CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)')).toBe(
      'CC BY-SA 4.0',
    );
    expect(licenceShort('Public domain')).toBe('Public domain');
    const list = [
      { key: 'B', title: 'B', installed: true },
      { key: 'C', title: 'C', installed: false },
      { key: 'A', title: 'A', installed: false },
    ];
    expect(sortTemplates(list).map((x) => x.key)).toEqual(['A', 'C', 'B']);
    expect(languageLabel('de')).toBe('Deutsch');
    expect(languageLabel('fr')).toBe('fr');
  });
});

describe('catalog I/O messages', () => {
  it('exist in both locales with the same placeholders', () => {
    const keys = Object.keys(de).filter((k) =>
      /^(catalogTemplates|catalogImport|catalogExport|catalogUpdate)\./.test(k),
    );
    expect(keys.length).toBeGreaterThan(60);
    for (const k of keys) {
      expect(en, k).toHaveProperty([k]);
      const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(ph(en[k as keyof typeof en]), k).toEqual(ph(de[k as keyof typeof de]));
    }
    expect(de['webhooks.event.catalog.update_available']).toBeTruthy();
    expect(en['webhooks.event.catalog.update_available']).toBeTruthy();
  });
});
