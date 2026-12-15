import { request } from '../api/client';
import type { Page } from '../api/types';
import { t, type MessageKey } from '../i18n';

/** Webhooks API and labels (REQ-1.24, ADR-12); see docs/operations.md "Webhooks". */
export const WEBHOOK_EVENTS = [
  'spec.revision.approved',
  'spec.revision.submitted',
  'decision.accepted',
  'decision.rejected',
  'task.status_changed',
  // Phase 7: compliance (docs/contracts/phase7.md "Domain events").
  'catalog.revision.approved',
  'catalog.update_available',
  'compliance.deviation_due',
  'compliance.deviation_overdue',
  'compliance.applicability_proposed',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export type WebhookView = {
  id: string;
  url: string;
  description: string;
  events: WebhookEvent[];
  active: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type WebhookWithSecret = WebhookView & { secret: string };
export type DeliveryView = {
  id: string;
  eventType: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempt: number;
  responseCode: number | null;
  lastError: string | null;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
};

const enc = encodeURIComponent;
const W = (key: string) => `/api/v1/projects/${enc(key)}/webhooks`;
const H = (key: string, id: string) => `${W(key)}/${enc(id)}`;

export const webhooksApi = {
  list: (key: string) => request<Page<WebhookView>>(W(key)).then((p) => p.items),
  create: (key: string, body: { url: string; events: WebhookEvent[]; description: string }) =>
    request<WebhookWithSecret>(W(key), { method: 'POST', body }),
  update: (key: string, h: WebhookView, body: Partial<Pick<WebhookView, 'active'>>) =>
    request<WebhookView>(H(key, h.id), { method: 'PATCH', body, ifMatch: h.version }),
  remove: (key: string, h: WebhookView) =>
    request<void>(H(key, h.id), { method: 'DELETE', ifMatch: h.version }),
  rotate: (key: string, h: WebhookView) =>
    request<WebhookWithSecret>(`${H(key, h.id)}/rotate-secret`, {
      method: 'POST',
      ifMatch: h.version,
    }),
  ping: (key: string, id: string) =>
    request<DeliveryView>(`${H(key, id)}/ping`, { method: 'POST' }),
  deliveries: (key: string, id: string) =>
    request<Page<DeliveryView>>(`${H(key, id)}/deliveries?limit=50`).then((p) => p.items),
  redeliver: (key: string, id: string, deliveryId: string) =>
    request<DeliveryView>(`${H(key, id)}/deliveries/${enc(deliveryId)}/redeliver`, {
      method: 'POST',
    }),
};

export const eventLabel = (e: string) =>
  (WEBHOOK_EVENTS as readonly string[]).includes(e) || e === 'webhook.ping'
    ? t(`webhooks.event.${e}` as MessageKey)
    : e;
