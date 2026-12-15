import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Me, ProjectView } from '../api/types';

/** Mirrors the server rule (permissions.ts): workspace admins hold project.admin in every project. */
export const isProjectAdmin = (project: Pick<ProjectView, 'myRole'>, me: Me | undefined) =>
  project.myRole === 'admin' || !!me?.isWorkspaceAdmin;

export function useProjectAdmin(project: Pick<ProjectView, 'myRole'>): boolean {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  return isProjectAdmin(project, me.data);
}
