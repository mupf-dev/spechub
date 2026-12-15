import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Me, ProjectRole } from '../api/types';
import { getLocale, setLocale, t } from '../i18n';
import { mayManageAgents, useAdminProjects } from '../pages/AgentsPage';
import { inboxCountQuery } from '../pages/InboxPage';
import { pendingChatQuery } from '../pages/ChatDecisionsPage';
import { applyTheme, loadTheme, nextTheme, type ThemeMode } from '../lib/theme';
import { isComplianceManager, mayOpenWorkspace } from '../lib/catalogs';
import { whoamiQuery } from '../pages/catalog/access';
import { initials, projectNav, projectOfPath, type NavArea } from '../lib/shell';
import { roleLabel } from './common';
import { Icon, type IconName } from './icons';
import { LegalLinks } from './LegalLinks';
import { MenuButton, type MenuItem } from './MenuButton';
import { SearchBox } from './SearchBox';
import { useShortcuts } from './shortcuts';

const LAST_PROJECT = 'spechub.lastProject';
const canWrite = (r: ProjectRole | null | undefined) =>
  r === 'admin' || r === 'maintainer' || r === 'contributor';
const isMaintainer = (r: ProjectRole | null | undefined) => r === 'admin' || r === 'maintainer';
const enc = encodeURIComponent;

function readLastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

/** True while the viewport is narrow (sidebar as drawer). */
function useNarrow(): boolean {
  const q = '(max-width: 900px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(q).matches === true);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * App shell (design C „Klar & freundlich“): left sidebar with project switcher, navigation
 * with counters, help and the signed-in user; top bar with search, theme and „Neu“. Below
 * 900 px the sidebar is a drawer behind the menu button.
 */
export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const [theme, setTheme] = useState<ThemeMode>(loadTheme);
  const search = useRef<HTMLInputElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const narrow = useNarrow();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const routeProject = projectOfPath(location.pathname);
  const [lastProject, setLastProject] = useState<string | null>(readLastProject);
  useEffect(() => {
    if (!routeProject || routeProject === lastProject) return;
    setLastProject(routeProject);
    try {
      localStorage.setItem(LAST_PROJECT, routeProject);
    } catch {
      // storage unavailable
    }
  }, [routeProject, lastProject]);

  const inbox = useQuery(inboxCountQuery);
  const inboxCount = inbox.data?.total ?? 0;
  const chat = useQuery(pendingChatQuery);
  const chatCount = chat.data?.length ?? 0;
  const adminProjects = useAdminProjects();
  const who = useQuery(whoamiQuery);
  const cm = isComplianceManager(who.data);
  // Compliance managers set agent catalog scopes (REQ-2.16), so they see the agents too.
  const showAgents = mayManageAgents(me, adminProjects.adminKeys) || cm;
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects, staleTime: 60_000 });
  // Route project, else the last visited one, else the first visible project.
  const projectKey = routeProject ?? lastProject ?? projects.data?.items[0]?.key ?? null;
  const project = useQuery({
    queryKey: ['project', projectKey ?? ''],
    queryFn: () => api.project(projectKey!),
    enabled: !!projectKey,
    retry: false,
  });
  // A remembered project that no longer exists or is not visible: forget it.
  const forget = !routeProject && !!lastProject && !!project.error;
  useEffect(() => {
    if (!forget) return;
    setLastProject(null);
    try {
      localStorage.removeItem(LAST_PROJECT);
    } catch {
      // storage unavailable
    }
  }, [forget]);
  const p = project.data;
  const hasProject = !!projectKey && !!p;
  const specs = useQuery({
    queryKey: ['specs', projectKey ?? '', false],
    queryFn: () => api.specs(projectKey!, false),
    enabled: hasProject,
  });
  const decisions = useQuery({
    queryKey: ['decisions', projectKey ?? '', {}],
    queryFn: () => api.decisions(projectKey!, {}),
    enabled: hasProject,
  });
  const plans = useQuery({
    queryKey: ['plans', projectKey ?? '', '', false],
    queryFn: () => api.plans(projectKey!, {}),
    enabled: hasProject,
  });

  const toggleTheme = () => {
    const next = nextTheme(theme);
    applyTheme(next);
    setTheme(next);
  };

  useShortcuts(
    [
      { keys: 'g p', label: 'shortcuts.projects', run: () => navigate('/projects') },
      { keys: 'g r', label: 'shortcuts.inbox', run: () => navigate('/inbox') },
      { keys: 'g k', label: 'shortcuts.catalogs', run: () => navigate('/catalogs') },
      { keys: '/', label: 'shortcuts.search', run: () => search.current?.focus() },
      { keys: 't', label: 'shortcuts.theme', run: toggleTheme },
    ],
    [navigate, theme],
  );

  // Drawer: close on navigation, Esc closes and returns focus to the menu button.
  useEffect(() => setDrawerOpen(false), [location.pathname, location.search]);
  useEffect(() => {
    if (!narrow) setDrawerOpen(false);
  }, [narrow]);
  useEffect(() => {
    if (!drawerOpen) return;
    sidebar.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setDrawerOpen(false);
      menuButton.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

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

  const pathFor = (area: NavArea) => {
    const base = `/projects/${enc(projectKey ?? '')}`;
    if (area === 'specs') return base;
    if (area === 'audit') return `${base}/audit`;
    return `${base}?tab=${area}`;
  };
  const nav = projectNav(location.pathname, location.search, projectKey);
  const countOf = (n: number | undefined, more?: boolean) =>
    n === undefined ? undefined : `${n}${more ? '+' : ''}`;

  const projectItems: { area: NavArea; icon: IconName; label: string; count?: string }[] = [
    {
      area: 'specs',
      icon: 'spec',
      label: t('project.tab.specs'),
      count: countOf(specs.data?.items.length, !!specs.data?.nextCursor),
    },
    {
      area: 'decisions',
      icon: 'adr',
      label: t('project.tab.decisions'),
      count: countOf(decisions.data?.items.length, !!decisions.data?.nextCursor),
    },
    {
      area: 'plans',
      icon: 'plan',
      label: t('project.tab.plans'),
      count: countOf(plans.data?.length),
    },
    ...(isMaintainer(p?.myRole)
      ? [{ area: 'audit' as const, icon: 'audit' as const, label: t('audit.link') }]
      : []),
    { area: 'settings', icon: 'gear', label: t('project.tab.settings') },
  ];
  const specList = specs.data?.items ?? [];

  const switchItems: MenuItem[] = [
    ...(projects.data?.items ?? []).map((x) => ({
      key: x.key,
      to: `/projects/${enc(x.key)}`,
      current: x.key === projectKey,
      label: (
        <>
          <span className="proj-avatar small" aria-hidden="true">
            {initials(x.name)}
          </span>
          <span className="menu-text">
            <b>{x.name}</b>
            <span className="muted small">{x.key}</span>
          </span>
        </>
      ),
    })),
    {
      key: '__all',
      to: '/projects',
      label: <span className="menu-all">{t('nav.allProjects')}</span>,
    },
  ];

  const writer = hasProject && !!p && canWrite(p.myRole);
  const newItems: MenuItem[] = [
    ...(writer
      ? [
          { key: 'spec', to: `/projects/${enc(projectKey!)}?create=1`, label: t('new.spec') },
          {
            key: 'decision',
            to: `/projects/${enc(projectKey!)}?tab=decisions&propose=1`,
            label: t('new.decision'),
          },
          {
            key: 'plan',
            to: `/projects/${enc(projectKey!)}?tab=plans&create=1`,
            label: t('new.plan'),
          },
        ]
      : []),
    { key: 'project', to: '/projects?create=1', label: t('new.project') },
  ];

  const sidebarHidden = narrow && !drawerOpen;
  return (
    <div className={`app${drawerOpen ? ' drawer-open' : ''}`}>
      <a href="#main" className="skip-link">
        {t('nav.skip')}
      </a>
      <aside
        ref={sidebar}
        id="app-sidebar"
        className="sidebar"
        aria-label={t('nav.sidebar')}
        // Closed drawer: out of the tab order and the accessibility tree.
        inert={sidebarHidden || undefined}
      >
        <div className="sidebar-top">
          <Link to="/projects" className="brand">
            <Icon name="logo" size={26} />
            <span>SpecHub</span>
          </Link>
          {narrow && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('nav.menuClose')}
              onClick={() => {
                setDrawerOpen(false);
                menuButton.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        <MenuButton
          className="proj-card"
          ariaLabel={p ? `${t('nav.projectSwitch')}: ${p.name} (${p.key})` : t('nav.projectSwitch')}
          menuLabel={t('nav.projectSwitch')}
          items={switchItems}
          label={
            <>
              <span className="proj-avatar" aria-hidden="true">
                {p ? initials(p.name) : <Icon name="home" size={16} />}
              </span>
              <span className="proj-text">
                <b>{p ? p.name : t('nav.noProject')}</b>
                <span>
                  {p
                    ? `${p.key}${p.myRole ? ` · ${roleLabel(p.myRole)}` : ''}`
                    : t('nav.allProjects')}
                </span>
              </span>
              <Icon name="down" size={15} />
            </>
          }
        />
        <nav className="snav-list" aria-label={t('nav.main')}>
          {hasProject &&
            projectItems.map((it) => {
              const active = nav.area === it.area;
              return (
                <div key={it.area} className="snav-group">
                  <Link
                    to={pathFor(it.area)}
                    className={`snav${active ? ' is-active' : ''}`}
                    aria-current={active && nav.exact ? 'page' : undefined}
                  >
                    <Icon name={it.icon} size={19} />
                    <span className="snav-label">{it.label}</span>
                    {it.count !== undefined && (
                      <span className="snav-count" aria-hidden="true">
                        {it.count}
                      </span>
                    )}
                    {it.count !== undefined && <span className="sr-only">({it.count})</span>}
                  </Link>
                  {it.area === 'specs' && active && specList.length > 0 && (
                    <div className="snav-sub">
                      {specList.slice(0, 8).map((s) => {
                        const cur = nav.spec === s.key;
                        return (
                          <Link
                            key={s.key}
                            to={`/projects/${enc(projectKey!)}/specs/${enc(s.key)}`}
                            className={cur ? 'is-active' : undefined}
                            aria-current={cur ? 'page' : undefined}
                            title={`${s.key} ${s.title}`}
                          >
                            <span className="mono">{s.key}</span> {s.title}
                          </Link>
                        );
                      })}
                      {specList.length > 8 && (
                        <Link to={pathFor('specs')} className="muted">
                          {t('nav.moreSpecs', { n: specList.length - 8 })}
                        </Link>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          {hasProject && <hr className="snav-sep" />}
          {!hasProject && (
            <NavLink to="/projects" end className="snav">
              <Icon name="home" size={19} />
              <span className="snav-label">{t('nav.projects')}</span>
            </NavLink>
          )}
          <NavLink
            to="/inbox"
            className="snav"
            title={t('nav.inboxCount', { n: inboxCount })}
            aria-label={t('nav.inboxCount', { n: inboxCount })}
          >
            <Icon name="inbox" size={19} />
            <span className="snav-label">{t('nav.inbox')}</span>
            {inboxCount > 0 && <span className="snav-count is-hot">{inboxCount}</span>}
          </NavLink>
          <NavLink
            to="/chat-decisions"
            className="snav"
            title={t('nav.chatDecisionsCount', { n: chatCount })}
            aria-label={t('nav.chatDecisionsCount', { n: chatCount })}
          >
            <Icon name="chat" size={19} />
            <span className="snav-label">{t('nav.chatDecisions')}</span>
            {chatCount > 0 && <span className="snav-count is-hot">{chatCount}</span>}
          </NavLink>
          <NavLink to="/catalogs" className="snav">
            <Icon name="catalog" size={19} />
            <span className="snav-label">{t('nav.catalogs')}</span>
          </NavLink>
          {showAgents && (
            <NavLink to="/agents" className="snav">
              <Icon name="agent" size={19} />
              <span className="snav-label">{t('nav.agents')}</span>
            </NavLink>
          )}
          {mayOpenWorkspace(me, cm) && (
            <NavLink to="/workspace" className="snav">
              <Icon name="workspace" size={19} />
              <span className="snav-label">{t('nav.workspace')}</span>
            </NavLink>
          )}
          {me.isWorkspaceAdmin && (
            <NavLink to="/users" className="snav">
              <Icon name="users" size={19} />
              <span className="snav-label">{t('nav.users')}</span>
            </NavLink>
          )}
        </nav>
        <span className="spacer" />
        <div className="side-foot">
          <button
            type="button"
            className="snav snav-button"
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }))}
          >
            <Icon name="help" size={19} />
            <span className="snav-label">{t('nav.help')}</span>
            <kbd>?</kbd>
          </button>
          <div className="me">
            <span className="avatar" aria-hidden="true">
              {initials(me.displayName)}
            </span>
            <Link
              to="/account"
              className="me-text"
              title={t('nav.accountOf', { email: me.email ?? me.displayName })}
            >
              <b>{me.displayName}</b>
              <span>{me.email ?? t('nav.account')}</span>
            </Link>
            <button
              type="button"
              className="icon-btn"
              onClick={switchLocale}
              title={t('locale.switch')}
              aria-label={`${t('locale.switch')}: ${getLocale() === 'de' ? 'English' : 'Deutsch'}`}
            >
              <span className="locale-code">{getLocale() === 'de' ? 'EN' : 'DE'}</span>
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('auth.logout')}
              title={t('auth.logout')}
              onClick={() => void logout()}
            >
              <Icon name="logout" />
            </button>
          </div>
        </div>
      </aside>
      {drawerOpen && (
        <div className="drawer-backdrop" aria-hidden="true" onClick={() => setDrawerOpen(false)} />
      )}
      <div className="main-col">
        <header className="topbar">
          {narrow && (
            <button
              ref={menuButton}
              type="button"
              className="icon-btn menu-toggle"
              aria-label={t('nav.menu')}
              aria-expanded={drawerOpen}
              aria-controls="app-sidebar"
              onClick={() => setDrawerOpen(true)}
            >
              <Icon name="menu" />
            </button>
          )}
          <SearchBox ref={search} />
          <span className="spacer" />
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            aria-label={`${t('theme.toggle')} – ${t(`theme.${theme}` as const)}`}
            title={`${t(`theme.${theme}` as const)} (t)`}
          >
            <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'system'} />
          </button>
          <MenuButton
            className="primary new-button"
            align="end"
            menuLabel={t('new.menu')}
            items={newItems}
            label={
              <>
                <Icon name="plus" size={16} />
                <span className="new-label">{t('new.button')}</span>
              </>
            }
          />
        </header>
        <main id="main" tabIndex={-1}>
          {children}
        </main>
        <footer className="app-footer">
          <LegalLinks />
        </footer>
      </div>
    </div>
  );
}
