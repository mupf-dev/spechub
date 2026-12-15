import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { t } from '../i18n';
import { legalLinks } from '../lib/accounts';

/**
 * Links to the operator's privacy notice and imprint (REQ-1.38, DSGVO Art. 13), configured with
 * PRIVACY_URL and IMPRINT_URL. Renders nothing if neither is set.
 */
export function LegalLinks({ className }: { className?: string }) {
  const config = useQuery({ queryKey: ['authConfig'], queryFn: api.authConfig, retry: false });
  const links = legalLinks(config.data);
  if (links.length === 0) return null;
  return (
    <nav className={className ?? 'legal-links'} aria-label={t('legal.nav')}>
      {links.map((l) => (
        <a key={l.kind} href={l.url} target="_blank" rel="noopener noreferrer">
          {t(`legal.${l.kind}` as const)}
        </a>
      ))}
    </nav>
  );
}
