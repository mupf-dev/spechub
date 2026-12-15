import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Me } from '../../api/types';
import { isComplianceManager } from '../../lib/catalogs';

/** `GET /api/v1/me` (workspace roles); shared cache key for the whole app. */
export const whoamiQuery = {
  queryKey: ['whoami'],
  queryFn: api.whoami,
  staleTime: 60_000,
} as const;

/** Workspace settings for catalog approval (every human may read them). */
export const workspaceSettingsQuery = {
  queryKey: ['workspaceSettings'],
  queryFn: api.workspaceSettings,
  staleTime: 60_000,
} as const;

/**
 * The caller's standing for catalogs: profile (`/auth/me`), compliance manager role (from
 * `GET /api/v1/me`, never implied by workspace admin, ADR-17) and workspace admin.
 */
export function useCatalogAccess(): {
  me: Me | undefined;
  cm: boolean;
  admin: boolean;
  loading: boolean;
} {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 });
  const who = useQuery(whoamiQuery);
  return {
    me: me.data,
    cm: isComplianceManager(who.data),
    admin: !!me.data?.isWorkspaceAdmin,
    loading: me.isPending || who.isPending,
  };
}
