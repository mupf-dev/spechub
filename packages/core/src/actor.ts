/**
 * The identity on whose behalf a service call runs. Every service operation takes an Actor;
 * permission checks happen in the service layer only (ADR-8).
 */
export type ProjectRole = 'admin' | 'maintainer' | 'contributor' | 'reader';
export type AgentScope = 'read' | 'propose';

/**
 * A human decision that an agent recorded from a chat (REQ-1.29, ADR-21). Set on the human
 * actor while the decision is applied: on confirmation by the human (`confirm`) or directly
 * under a mandate (`delegation`). The human stays the deciding actor; the agent and its token
 * are the recorder. `appendAudit` adds this to the `after` document of every entry written.
 */
export type ChatOrigin = {
  chatDecisionId: string;
  mode: 'confirm' | 'delegation';
  agentId: string;
  agentLabel: string;
  tokenId: string;
  quote: string;
  recordedAt: string;
};

export type HumanActor = {
  kind: 'human';
  userId: string;
  displayName: string;
  isWorkspaceAdmin: boolean;
  /** Set when the request was authenticated with a personal API key (ADR-25). */
  apiKeyId?: string | undefined;
  /** Present only while a chat decision is applied on this human's behalf (ADR-21). */
  onBehalf?: ChatOrigin | undefined;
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
