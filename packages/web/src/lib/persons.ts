/**
 * Placeholders of erased persons (REQ-1.38, ADR-26). The API keeps neutral markers: name
 * columns read `Erased person (#1a2b3c4d)`, encrypted audit values of an erased person read
 * `{ erased: true, label }` (or `{ unreadable: true, label }` without a usable key). The UI
 * translates them.
 */
export type PersonMarker = { kind: 'erased' | 'unreadable'; id: string };

const LABEL = /^(Erased person|Unreadable) \(#([0-9a-f]{8})\)$/;

/** The marker behind a placeholder string or marker object, else null. */
export function personMarker(v: unknown): PersonMarker | null {
  if (typeof v === 'string') {
    const m = LABEL.exec(v);
    return m ? { kind: m[1] === 'Unreadable' ? 'unreadable' : 'erased', id: m[2]! } : null;
  }
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (
      keys.length === 2 &&
      typeof o.label === 'string' &&
      (o.erased === true || o.unreadable === true)
    ) {
      return personMarker(o.label);
    }
  }
  return null;
}

/** Replaces every marker in a JSON value by `format(marker)` (other values unchanged). */
export function localizePersons(v: unknown, format: (m: PersonMarker) => string): unknown {
  const m = personMarker(v);
  if (m) return format(m);
  if (Array.isArray(v)) return v.map((x) => localizePersons(x, format));
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = localizePersons(x, format);
    return out;
  }
  return v;
}
