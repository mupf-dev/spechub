import { useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Me } from '../api/types';
import { getLocale, setLocale, t } from '../i18n';
import { mayManageAgents, useAdminProjects } from '../pages/AgentsPage';
import { myReviewsQuery } from '../pages/MyReviewsPage';
import { pendingChatQuery } from '../pages/ChatDecisionsPage';
import { applyTheme, loadTheme, nextTheme, type ThemeMode } from '../lib/theme';
import { SearchBox } from './SearchBox';
import { useShortcuts } from './shortcuts';

export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [theme, setTheme] = useState<ThemeMode>(loadTheme);
  const search = useRef<HTMLInputElement>(null);
  const reviews = useQuery(myReviewsQuery);
  const reviewCount = reviews.data?.filter((r) => !r.approvedByMe).length ?? 0;
  const chat = useQuery(pendingChatQuery);
  const chatCount = chat.data?.length ?? 0;
  const adminProjects = useAdminProjects();
  const showAgents = mayManageAgents(me, adminProjects.adminKeys);

  const toggleTheme = () => {
    const next = nextTheme(theme);
    applyTheme(next);
    setTheme(next);
  };

  useShortcuts(
    [
      { keys: 'g p', label: 'shortcuts.projects', run: () => navigate('/projects') },
      { keys: 'g r', label: 'shortcuts.myReviews', run: () => navigate('/reviews') },
      { keys: '/', label: 'shortcuts.search', run: () => search.current?.focus() },
      { keys: 't', label: 'shortcuts.theme', run: toggleTheme },
    ],
    [navigate, theme],
  );

  const logout = async () => {
    try {
      await api.logout();
    } finally {
      qc.clear();
      await qc.invalidateQueries({ queryKey: ['me'] });
      navigate('/');
    }
  };

  const switchLocale = () => {
    setLocale(getLocale() === 'de' ? 'en' : 'de');
    window.location.reload();
  };

  return (
    <>
      <a href="#main" className="skip-link">
        {t('nav.skip')}
      </a>
      <header className="topbar">
        <Link to="/projects" className="brand">
          SpecHub
        </Link>
        <nav aria-label={t('nav.main')}>
          <NavLink to="/projects">{t('nav.projects')}</NavLink>
          <NavLink
            to="/reviews"
            title={t('nav.myReviewsCount', { n: reviewCount })}
            aria-label={t('nav.myReviewsCount', { n: reviewCount })}
          >
            {t('nav.myReviews')}
            {reviewCount > 0 && <span className="badge count">{reviewCount}</span>}
          </NavLink>
          <NavLink
            to="/chat-decisions"
            title={t('nav.chatDecisionsCount', { n: chatCount })}
            aria-label={t('nav.chatDecisionsCount', { n: chatCount })}
          >
            {t('nav.chatDecisions')}
            {chatCount > 0 && <span className="badge count">{chatCount}</span>}
          </NavLink>
          {showAgents && <NavLink to="/agents">{t('nav.agents')}</NavLink>}
          {me.isWorkspaceAdmin && <NavLink to="/users">{t('nav.users')}</NavLink>}
        </nav>
        <SearchBox ref={search} />
        <span className="spacer" />
        <button type="button" className="ghost" onClick={toggleTheme} title={t('theme.toggle')}>
          {t(`theme.${theme}` as const)}
        </button>
        <button type="button" className="ghost" onClick={switchLocale} title={t('locale.switch')}>
          {getLocale() === 'de' ? 'EN' : 'DE'}
        </button>
        <Link
          to="/account"
          className="muted user"
          title={t('nav.accountOf', { email: me.email ?? me.displayName })}
        >
          {me.displayName}
        </Link>
        <button type="button" className="ghost" onClick={() => void logout()}>
          {t('auth.logout')}
        </button>
        <button
          type="button"
          className="ghost"
          aria-label={t('shortcuts.title')}
          title={t('shortcuts.title')}
          onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }))}
        >
          ?
        </button>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </>
  );
}
