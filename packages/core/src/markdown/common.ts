import YAML from 'yaml';
import { validation } from '../errors.ts';

/** Normalise line endings and trim blank lines around a block; keeps inner formatting. */
export function normalizeBlock(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

export function splitFrontMatter(source: string): { data: Record<string, unknown>; body: string } {
  const text = source.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  if (!text.startsWith('---\n'))
    throw validation('Missing YAML front matter (file must start with ---).');
  const end = text.indexOf('\n---\n', 3);
  if (end < 0) throw validation('Unterminated YAML front matter.');
  let data: unknown;
  try {
    data = YAML.parse(text.slice(4, end));
  } catch (e) {
    throw validation(`Invalid YAML front matter: ${(e as Error).message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw validation('Front matter must be a mapping.');
  return { data: data as Record<string, unknown>, body: text.slice(end + 5) };
}

/**
 * Scalars are written plain where YAML reads them back as the same string, otherwise as a
 * JSON (double-quoted) string. Inside flow collections `,[]{}` are never plain; at block
 * level they are allowed after the first character.
 */
function scalar(v: unknown, inFlow: boolean): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  const shape = inFlow ? /^[A-Za-z0-9_./][^:#[\]{},"'\n]*$/ : /^[A-Za-z0-9_./][^:#"'\n]*$/;
  const plainOk = shape.test(s) && !/\s$/.test(s) && YAML.parse(s) === s;
  return plainOk ? s : JSON.stringify(s);
}

function value(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => scalar(x, true)).join(', ')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${k}: ${scalar(x, true)}`)
      .join(', ')}}`;
  }
  return scalar(v, false);
}

/** Deterministic front matter renderer: keys in the given order, flow style collections. */
export function renderFrontMatter(entries: [string, unknown][]): string {
  return `---\n${entries.map(([k, v]) => `${k}: ${value(v)}`).join('\n')}\n---\n`;
}

export type Block = { heading: string; body: string };

/**
 * Splits text at ATX headings of exactly `level`, ignoring headings inside fenced code.
 * Returns the preamble (text before the first heading) and the blocks.
 */
export function splitHeadings(text: string, level: number): { preamble: string; blocks: Block[] } {
  const prefix = '#'.repeat(level) + ' ';
  const lines = text.split('\n');
  const blocks: Block[] = [];
  const pre: string[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  let fence: string | null = null;
  for (const line of lines) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const marker = f[1]!;
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
    if (fence === null && !f && line.startsWith(prefix)) {
      if (current) blocks.push({ heading: current.heading, body: current.lines.join('\n') });
      current = { heading: line.slice(prefix.length).trim(), lines: [] };
      continue;
    }
    (current ? current.lines : pre).push(line);
  }
  if (current) blocks.push({ heading: current.heading, body: current.lines.join('\n') });
  return { preamble: pre.join('\n'), blocks };
}

export function asString(v: unknown, field: string): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  throw validation(`Front matter field "${field}" must be a string.`);
}

export function asStringArray(v: unknown, field: string): string[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw validation(`Front matter field "${field}" must be a list.`);
  return v.map((x) => asString(x, field));
}

export function asNullableString(v: unknown, field: string): string | null {
  return v === null || v === undefined ? null : asString(v, field);
}
