/**
 * Phase 7 catalog I/O helpers for the web UI: OSCAL import (file checks, preview target),
 * export (file names, licensed-text conflict), update source status and template installs.
 * Contract: docs/contracts/phase7.md (notes of agent B2).
 */
import { ApiError } from '../api/client';
import type {
  CatalogControl,
  CatalogRevisionSummary,
  CatalogSummary,
} from '../api/catalog-types';
import { getLocale, t, type MessageKey } from '../i18n';

/** Upper bound of the server (64 MiB OSCAL document, contract phase 7). */
export const OSCAL_MAX_BYTES = 64 * 1024 * 1024;
/** From this size on the import dialog says that reading and checking take a moment. */
export const OSCAL_LARGE_BYTES = 2 * 1024 * 1024;

/** Problem with a chosen file before anything is uploaded; null when it may be sent. */
export function checkOscalFile(f: {
  name: string;
  size: number;
  type?: string;
}): MessageKey | null {
  if (f.size === 0) return 'catalogImport.file.empty';
  if (f.size > OSCAL_MAX_BYTES) return 'catalogImport.file.tooLarge';
  const json = /\.json$/i.test(f.name) || (f.type ?? '').includes('json');
  return json ? null : 'catalogImport.file.notJson';
}

/** 1536 → "1,5 KB" (locale decimal separator via Intl). */
export function formatBytes(n: number, locale = getLocale() === 'de' ? 'de-DE' : 'en-GB'): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 || v >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(v)} ${units[i]}`;
}

/** Key the import uses: the typed key (upper case) or the server's suggestion. */
export const importKey = (typed: string, suggested: string) =>
  typed.trim().toUpperCase() || suggested;

/** Whether an import into `key` adds a draft to an existing catalog (from the catalog list). */
export const importTargetExists = (key: string, catalogs: Pick<CatalogSummary, 'key'>[]) =>
  catalogs.some((c) => c.key === key);

/**
 * `lastStatus` of an update source (`unchanged`, `unchanged content`, `draft revision N
 * created`, `pending: update draft revision N is still open`, `error: …`) parsed for display.
 */
export type UpdateStatus =
  | { kind: 'unchanged' }
  | { kind: 'unchangedContent' }
  | { kind: 'created'; revision: number }
  | { kind: 'pending'; revision: number | null }
  | { kind: 'error'; detail: string }
  | { kind: 'other'; detail: string };

export function parseUpdateStatus(s: string | null | undefined): UpdateStatus | null {
  const v = s?.trim();
  if (!v) return null;
  if (v === 'unchanged') return { kind: 'unchanged' };
  if (v === 'unchanged content') return { kind: 'unchangedContent' };
  const created = /^draft revision (\d+) created$/.exec(v);
  if (created) return { kind: 'created', revision: Number(created[1]) };
  if (v.startsWith('pending:')) {
    const n = /revision (\d+)/.exec(v);
    return { kind: 'pending', revision: n ? Number(n[1]) : null };
  }
  if (v.startsWith('error:')) return { kind: 'error', detail: v.slice(6).trim() };
  return { kind: 'other', detail: v };
}

export function updateStatusLabel(st: UpdateStatus): string {
  switch (st.kind) {
    case 'unchanged':
      return t('catalogUpdate.status.unchanged');
    case 'unchangedContent':
      return t('catalogUpdate.status.unchangedContent');
    case 'created':
      return t('catalogUpdate.status.created', { n: st.revision });
    case 'pending':
      return st.revision !== null
        ? t('catalogUpdate.status.pending', { n: st.revision })
        : t('catalogUpdate.status.pendingAny');
    case 'error':
      return t('catalogUpdate.status.error', { detail: st.detail });
    case 'other':
      return st.detail;
  }
}

/** The open update draft (author kind `system`, the update check), if any. */
export const openUpdateDraft = (
  revisions: Pick<CatalogRevisionSummary, 'status' | 'number' | 'authorKind'>[],
) =>
  revisions
    .filter((r) => r.authorKind === 'system' && (r.status === 'draft' || r.status === 'in_review'))
    .sort((a, b) => b.number - a.number)[0] ?? null;

/** Control IDs with licensed text when a template export was refused (`CONFLICT`), else null. */
export function exportConflictControls(err: unknown): string[] | null {
  if (!(err instanceof ApiError) || err.problem.code !== 'CONFLICT') return null;
  const d = err.problem.details as { controls?: unknown } | undefined;
  return Array.isArray(d?.controls) ? d.controls.filter((x) => typeof x === 'string') : [];
}

/** IDs of controls with statement or guidance text (what a template export must not carry). */
export const controlsWithText = (controls: Pick<CatalogControl, 'id' | 'statement' | 'guidance'>[]) =>
  controls.filter((c) => c.statement.trim() !== '' || c.guidance.trim() !== '').map((c) => c.id);

/** File name for a downloaded export: server name or `<KEY>-r<n>.oscal.json` / `.md`. */
export const exportFilename = (
  server: string | null,
  key: string,
  n: number,
  format: 'oscal' | 'markdown',
) => server ?? `${key}-r${n}.${format === 'markdown' ? 'md' : 'oscal.json'}`;

/** Offers a blob as a download (browser only). */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Templates in gallery order: not installed first, then by title. */
export const sortTemplates = <T extends { installed: boolean; title: string }>(list: T[]) =>
  [...list].sort(
    (a, b) => Number(a.installed) - Number(b.installed) || a.title.localeCompare(b.title),
  );

/** Short licence for a badge: `CC BY-SA 4.0 (https://…)` → `CC BY-SA 4.0`. */
export const licenceShort = (licence: string) =>
  licence.replace(/\s*\(https?:[^)]*\)\s*$/, '').trim();

/** Language label of a template (`de`, `en`), falling back to the code. */
export const languageLabel = (code: string) =>
  code === 'de' || code === 'en' ? t(`catalogTemplates.lang.${code}` as const) : code;
