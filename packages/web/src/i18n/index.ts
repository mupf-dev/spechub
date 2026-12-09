import { de } from './de';
import { en } from './en';

/** Every UI string key; `de` is the reference catalogue. */
export type MessageKey = keyof typeof de;
/** A complete catalogue: missing or extra keys fail type checking. */
export type Catalogue = Record<MessageKey, string>;
export type Locale = 'de' | 'en';

export const catalogues: Record<Locale, Catalogue> = { de, en };

const KEY = 'spechub.locale';
let locale: Locale = 'de';

export function initLocale(): Locale {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'de' || v === 'en') locale = v;
  } catch {
    // storage unavailable
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
  return locale;
}

export const getLocale = (): Locale => locale;

export function setLocale(l: Locale): void {
  locale = l;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    // storage unavailable
  }
}

/** Replaces `{name}` placeholders with values from `params`. */
export function format(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) =>
    name in params ? String(params[name]) : m,
  );
}

/** Translate a key in the current locale. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return format(catalogues[locale][key], params);
}

/** Placeholder names used in a template, sorted (for catalogue consistency checks). */
export function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}
