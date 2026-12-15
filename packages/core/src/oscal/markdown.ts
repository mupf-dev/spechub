import type { OscalParam, OscalPart, OscalProp } from './types.ts';

/** Display label of a part or control: the first `label` prop without class. */
export function labelOf(props: readonly OscalProp[] | undefined): string | undefined {
  return props?.find((p) => p.name === 'label' && p.class === undefined)?.value;
}

/**
 * Flattens an OSCAL part (statement, guidance) to Markdown: the part's prose as a paragraph,
 * then its sub-parts as a nested list (`- a. prose`, two spaces per level). The function is
 * deterministic; export re-emits the original part when the stored Markdown still equals the
 * flattening of it (ADR-24 passthrough), so the exact layout only has to be stable.
 */
export function partToMarkdown(part: OscalPart): string {
  const blocks: string[] = [];
  if (part.prose !== undefined && part.prose.trim() !== '') blocks.push(part.prose.trim());
  const lines: string[] = [];
  listItems(part.parts ?? [], 0, lines);
  if (lines.length > 0) blocks.push(lines.join('\n'));
  return blocks.join('\n\n');
}

function listItems(parts: readonly OscalPart[], depth: number, out: string[]): void {
  const indent = '  '.repeat(depth);
  for (const p of parts) {
    const text = [labelOf(p.props), p.title, p.prose?.trim()]
      .filter((s): s is string => s !== undefined && s !== '')
      .join(' ');
    // Continuation lines of multi-line prose are indented below the list marker.
    out.push(`${indent}- ${text.split('\n').join(`\n${indent}  `)}`.trimEnd());
    listItems(p.parts ?? [], depth + 1, out);
  }
}

const insertion = /\{\{\s*insert:\s*param,\s*([^\s}]+)\s*\}\}/g;

/**
 * Renders OSCAL parameter insertions `{{ insert: param, id }}` (ADR-24): set values joined by
 * ", ", otherwise a selection `[Selection (one or more): a; b]`, otherwise the label as
 * `[Assignment: label]`; unknown parameters stay as `[id]`. Insertions inside selection
 * choices (NIST) are resolved too, up to three levels deep.
 */
export function renderParameterInsertions(text: string, params: readonly OscalParam[]): string {
  const byId = new Map(params.map((p) => [p.id, p]));
  let out = text;
  for (let depth = 0; depth < 3 && out.includes('{{'); depth++) {
    out = replaceOnce(out, byId);
  }
  return out;
}

function replaceOnce(text: string, byId: Map<string, OscalParam>): string {
  return text.replace(insertion, (_m, id: string) => {
    const p = byId.get(id);
    if (!p) return `[${id}]`;
    if (p.values && p.values.length > 0) return p.values.join(', ');
    if (p.select?.choice && p.select.choice.length > 0) {
      const many = p.select['how-many'] === 'one-or-more' ? ' (one or more)' : '';
      return `[Selection${many}: ${p.select.choice.join('; ')}]`;
    }
    return `[Assignment: ${p.label ?? id}]`;
  });
}
