import type { Priority, SpecContent, SpecContentInput, TextSection } from '../api/types';

/** Editable draft state. `uid` is a client-only identity for React keys and focus handling. */
export type DraftCriterion = { uid: string; number: number | null; text: string };
export type DraftRequirement = {
  uid: string;
  number: number | null;
  priority: Priority;
  text: string;
  criteria: DraftCriterion[];
};
export type DraftState = Record<TextSection, string> & { requirements: DraftRequirement[] };

let seq = 0;
export const uid = () => `u${++seq}`;

export function toDraft(c: SpecContent): DraftState {
  return {
    context: c.context,
    goals: c.goals,
    nonGoals: c.nonGoals,
    constraints: c.constraints,
    openQuestions: c.openQuestions,
    requirements: c.requirements.map((r) => ({
      uid: uid(),
      number: r.number,
      priority: r.priority,
      text: r.text,
      criteria: r.criteria.map((a) => ({ uid: uid(), number: a.number, text: a.text })),
    })),
  };
}

/** Converts editor state to the PUT body; existing numbers are kept, new items have none. */
export function toInput(d: DraftState): SpecContentInput {
  return {
    context: d.context,
    goals: d.goals,
    nonGoals: d.nonGoals,
    constraints: d.constraints,
    openQuestions: d.openQuestions,
    requirements: d.requirements.map((r) => ({
      ...(r.number !== null ? { number: r.number } : {}),
      priority: r.priority,
      text: r.text,
      criteria: r.criteria.map((a) => ({
        ...(a.number !== null ? { number: a.number } : {}),
        text: a.text,
      })),
    })),
  };
}

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const copy = list.slice();
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

const GWT = [/\bgiven\b|\bgegeben\b|\bangenommen\b/i, /\bwhen\b|\bwenn\b/i, /\bthen\b|\bdann\b/i];

/** AC-1.4.2: non-blocking check whether a criterion follows Given/When/Then. */
export function lacksGivenWhenThen(text: string): boolean {
  if (!text.trim()) return false;
  return !GWT.every((re) => re.test(text));
}
