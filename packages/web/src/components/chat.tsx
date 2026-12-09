import type { ChatOrigin } from '../api/types';
import { t } from '../i18n';
import { shortQuote } from '../lib/chat';

/**
 * "im Chat entschieden" mark (REQ-1.29, ADR-21) with the recording agent and the quoted
 * statement as tooltip. Renders nothing without a chat origin.
 */
export function ChatBadge({ origin }: { origin: ChatOrigin | null | undefined }) {
  if (!origin) return null;
  const title = t('chat.badgeTitle', {
    agent: origin.agentLabel || '?',
    quote: shortQuote(origin.quote, 600),
  });
  return (
    <span className="badge chat" title={title} aria-label={title}>
      {t('chat.badge')}
    </span>
  );
}
