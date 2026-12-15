import { describe, expect, it } from 'vitest';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import { eventLabel, WEBHOOK_EVENTS } from '../src/lib/webhooks';

describe('webhooks tab (REQ-1.24)', () => {
  it('labels every subscribable event and the ping in both languages', () => {
    for (const e of [...WEBHOOK_EVENTS, 'webhook.ping']) {
      expect(de).toHaveProperty([`webhooks.event.${e}`]);
      expect(en).toHaveProperty([`webhooks.event.${e}`]);
      expect(eventLabel(e)).not.toBe(e);
    }
    // Unknown event types are shown verbatim.
    expect(eventLabel('custom.thing')).toBe('custom.thing');
    for (const s of ['pending', 'succeeded', 'failed'])
      expect(de).toHaveProperty([`webhooks.delivery.${s}`]);
  });

  it('offers exactly the event types of the API', () => {
    expect([...WEBHOOK_EVENTS].sort()).toEqual([
      'catalog.revision.approved',
      'catalog.update_available',
      'compliance.applicability_proposed',
      'compliance.deviation_due',
      'compliance.deviation_overdue',
      'decision.accepted',
      'decision.rejected',
      'spec.revision.approved',
      'spec.revision.submitted',
      'task.status_changed',
    ]);
  });
});
