import type { z } from 'zod';
import { DomainError } from '../errors.ts';
import type { SpecContent } from '../model.ts';
import type { specEditSchema } from '../schemas.ts';

export type SpecEdit = z.output<typeof specEditSchema>;

const EDIT_HINT =
  'Read the latest approved revision (get_spec) and use the keys shown there; new requirements and criteria get their keys from the server.';

function editError(message: string): DomainError {
  return new DomainError('VALIDATION_FAILED', message, { hint: EDIT_HINT });
}

/**
 * Applies targeted edits (section replace, requirement/criterion add/update/remove) in order
 * to the content of a base revision. Keys refer to the base; kept items keep their numbers,
 * new items get numbers from the server when the content is written.
 */
export function applySpecEdits(
  base: SpecContent,
  specNumber: number,
  edits: readonly SpecEdit[],
): SpecContent {
  const out: SpecContent = {
    ...base,
    requirements: base.requirements.map((r) => ({
      ...r,
      criteria: r.criteria.map((a) => ({ ...a })),
    })),
  };
  const ownSpec = (key: string, specNo: string) => {
    if (Number(specNo) !== specNumber) {
      throw editError(`${key} does not belong to SPEC-${specNumber}.`);
    }
  };
  const findReq = (key: string) => {
    const [, s, n] = /^REQ-(\d+)\.(\d+)$/.exec(key)!;
    ownSpec(key, s!);
    const r = out.requirements.find((x) => x.number === Number(n));
    if (!r) throw editError(`${key} does not exist in the base revision.`);
    return r;
  };
  const findAc = (key: string) => {
    const [, s, rn, an] = /^AC-(\d+)\.(\d+)\.(\d+)$/.exec(key)!;
    ownSpec(key, s!);
    const r = out.requirements.find((x) => x.number === Number(rn));
    const idx = r ? r.criteria.findIndex((a) => a.number === Number(an)) : -1;
    if (!r || idx < 0) throw editError(`${key} does not exist in the base revision.`);
    return { r, idx };
  };
  for (const e of edits) {
    switch (e.op) {
      case 'set_section':
        out[e.section] = e.text;
        break;
      case 'add_requirement':
        out.requirements.push({
          priority: e.priority,
          text: e.text,
          criteria: e.criteria.map((text) => ({ text })),
        });
        break;
      case 'update_requirement': {
        if (e.priority === undefined && e.text === undefined) {
          throw editError(`update_requirement ${e.key}: give priority and/or text.`);
        }
        const r = findReq(e.key);
        if (e.priority !== undefined) r.priority = e.priority;
        if (e.text !== undefined) r.text = e.text;
        break;
      }
      case 'remove_requirement': {
        const r = findReq(e.key);
        out.requirements = out.requirements.filter((x) => x !== r);
        break;
      }
      case 'add_criterion':
        findReq(e.requirement).criteria.push({ text: e.text });
        break;
      case 'update_criterion': {
        const { r, idx } = findAc(e.key);
        r.criteria[idx]!.text = e.text;
        break;
      }
      case 'remove_criterion': {
        const { r, idx } = findAc(e.key);
        r.criteria.splice(idx, 1);
        break;
      }
    }
  }
  return out;
}
