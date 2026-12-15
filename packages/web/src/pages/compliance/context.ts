import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { complianceApi } from '../../api/compliance';
import type { MemberView, ProjectView } from '../../api/types';
import { isComplianceManager } from '../../lib/catalogs';
import {
  complianceRights,
  deviationSettings,
  utcToday,
  type ApproverContext,
  type ComplianceRights,
} from '../../lib/compliance';
import { whoamiQuery } from '../catalog/access';

export const complianceKey = (project: string) => ['compliance', project] as const;

export const coverageQuery = (project: string) => ({
  queryKey: [...complianceKey(project), 'coverage'],
  queryFn: () => complianceApi.coverage(project),
});
export const subscriptionsQuery = (project: string) => ({
  queryKey: [...complianceKey(project), 'subscriptions'],
  queryFn: () => complianceApi.subscriptions(project),
});
export const openProposalsQuery = (project: string) => ({
  queryKey: [...complianceKey(project), 'proposals', 'open'],
  queryFn: () => complianceApi.proposals(project, { state: 'open' }),
});
export const membersQuery = (project: string) => ({
  queryKey: ['members', project],
  queryFn: () => api.members(project),
  staleTime: 60_000,
});

export type ComplianceCtx = {
  project: ProjectView;
  key: string;
  rights: ComplianceRights;
  approver: ApproverContext;
  reminderDays: number;
  today: string;
  members: MemberView[];
  /** Refetch everything that shows compliance data (tab, trace panel, bundles). */
  refresh: () => Promise<void>;
};

/** Permissions, settings and caches shared by the parts of the compliance tab. */
export function useComplianceCtx(project: ProjectView): ComplianceCtx {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  const who = useQuery(whoamiQuery);
  const members = useQuery(membersQuery(project.key));
  const rights = complianceRights(project.myRole, !!me.data?.isWorkspaceAdmin);
  const settings = deviationSettings(project);
  return {
    project,
    key: project.key,
    rights,
    approver: {
      meId: me.data?.id,
      maintainer: rights.maintainer,
      complianceManager: isComplianceManager(who.data),
      solo: project.approvalMode === 'solo',
      setting: settings.approval,
    },
    reminderDays: settings.reminderDays,
    today: utcToday(),
    members: members.data?.items ?? [],
    refresh: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: complianceKey(project.key) }),
        qc.invalidateQueries({ queryKey: ['reqTrace', project.key] }),
        qc.invalidateQueries({ queryKey: ['context', project.key] }),
        qc.invalidateQueries({ queryKey: ['chatDecisions'] }),
      ]);
    },
  };
}
