import type {
  ExternalRefInput,
  ExternalRefTarget,
  ExternalRefView,
} from '../services/external-refs.ts';
import type { DomainEvent } from './events.ts';

/**
 * Integration adapter interface (ADR-12, REQ-1.24). Adapters for Azure DevOps, GitHub, Jira, …
 * implement this interface, are registered at startup (`adapterRegistry.register(...)` before
 * the outbox worker starts) and receive every domain event from the same outbox as webhooks.
 *
 * Delivery guarantees are those of webhooks: at least once, in no guaranteed order, retried
 * with exponential backoff for up to 24 hours. `onEvent` must therefore be idempotent
 * (deduplicate by `event.id`) and should finish within seconds; throwing marks the attempt as
 * failed and schedules a retry. No adapters are implemented yet.
 */
export interface IntegrationAdapter {
  /** Stable identifier, e.g. `github` or `azure-devops`; used as key of its delivery state. */
  readonly id: string;
  /** Called for each domain event (all projects, all types; filter inside the adapter). */
  onEvent(event: DomainEvent): Promise<void>;
  /**
   * Optional: reconciles external references of a spec or task with the external system and
   * returns the references the adapter wants to exist (system = adapter id). Callers add or
   * remove references through the external-refs service so that permissions and audit apply.
   */
  syncExternalRefs?(request: ExternalRefSyncRequest): Promise<ExternalRefInput[]>;
}

export type ExternalRefSyncRequest = {
  project: { id: string; key: string };
  target: ExternalRefTarget;
  /** The references currently stored for the target. */
  current: ExternalRefView[];
};

const ADAPTER_ID = /^[a-z][a-z0-9-]{1,49}$/;

/** In-process registry of adapters. */
export class AdapterRegistry {
  readonly #adapters = new Map<string, IntegrationAdapter>();

  register(adapter: IntegrationAdapter): void {
    if (!ADAPTER_ID.test(adapter.id)) {
      throw new Error(`Invalid adapter id "${adapter.id}" (lowercase letters, digits, dashes).`);
    }
    if (this.#adapters.has(adapter.id)) {
      throw new Error(`Adapter "${adapter.id}" is already registered.`);
    }
    this.#adapters.set(adapter.id, adapter);
  }

  unregister(id: string): void {
    this.#adapters.delete(id);
  }

  get(id: string): IntegrationAdapter | undefined {
    return this.#adapters.get(id);
  }

  ids(): string[] {
    return [...this.#adapters.keys()];
  }
}

/** The registry the server's outbox worker uses; adapters register here at startup. */
export const adapterRegistry = new AdapterRegistry();
