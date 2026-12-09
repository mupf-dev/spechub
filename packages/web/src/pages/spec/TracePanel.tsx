import { proposePath, RequirementLinksPanel } from '../../components/LinksPanel';

/**
 * Former requirement trace panel; now a thin wrapper around the unified Verknüpfungen panel
 * (UX P1.2, `components/LinksPanel.tsx`). Kept until all callers use `RequirementLinksPanel`.
 */
export const TracePanel = RequirementLinksPanel;
export { proposePath };
