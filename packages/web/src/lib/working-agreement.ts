import type { MemberView, WorkingAgreementVersionView, WorkingAgreementView } from '../api/types';

/**
 * Working agreement „Arbeitsweise“ (REQ-1.32): helpers for the project tab, the workspace
 * section and the default reviewers in the project settings.
 */

/**
 * Text the editor starts with: the record's own text, or for a project without its own
 * agreement the workspace default as a template to adapt.
 */
export function editorStartText(a: WorkingAgreementView): string {
  if (a.ownText.trim() !== '') return a.ownText;
  return a.project !== null && a.source === 'workspace' ? a.text : a.ownText;
}

/** Whether saving would change anything (text or a note to record). */
export function hasAgreementChange(a: WorkingAgreementView, text: string): boolean {
  return text.replace(/\r\n?/g, '\n') !== a.ownText;
}

/**
 * Version pairs for the history diff: each version with its predecessor (null for the first).
 * `versions` is newest first as returned by the API.
 */
export function withPrevious(
  versions: WorkingAgreementVersionView[],
): { version: WorkingAgreementVersionView; previous: WorkingAgreementVersionView | null }[] {
  return versions.map((v, i) => ({ version: v, previous: versions[i + 1] ?? null }));
}

/** Members that can be default reviewers: human members with role contributor or higher. */
export function reviewerCandidates(members: MemberView[]): MemberView[] {
  return members.filter((m) => m.role !== 'reader');
}

/** Adds or removes a user id, keeping the order of the first selection. */
export function toggleReviewer(list: string[], id: string, on: boolean): string[] {
  if (on) return list.includes(id) ? list : [...list, id];
  return list.filter((x) => x !== id);
}

/**
 * Default reviewers that are no longer eligible (removed or reader); shown as a warning since
 * the server skips them when a review is requested.
 */
export function staleReviewers(ids: string[], members: MemberView[]): string[] {
  const ok = new Set(reviewerCandidates(members).map((m) => m.userId));
  return ids.filter((id) => !ok.has(id));
}
