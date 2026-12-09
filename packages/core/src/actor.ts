/**
 * The identity on whose behalf a service call runs. Every service operation takes an Actor;
 * permission checks happen in the service layer only (ADR-8).
 */
export type ProjectRole = 'admin' | 'maintainer' | 'contributor' | 'reader';
export type AgentScope = 'read' | 'propose';

export type HumanActor = {
  kind: 'human';
  userId: string;
  displayName: string;
  isWorkspaceAdmin: boolean;
};

export type AgentActor = {
  kind: 'agent';
  agentId: string;
  tokenId: string;
  displayName: string;
};

export type Actor = HumanActor | AgentActor;

/** Internal actor for migrations, seeding and imports run by operators. */
export type SystemActor = { kind: 'system'; displayName: string };

export const PROJECT_ROLES: readonly ProjectRole[] = [
  'admin',
  'maintainer',
  'contributor',
  'reader',
];
