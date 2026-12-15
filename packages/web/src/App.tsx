import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api/client';
import { ErrorBox, Loading } from './components/common';
import { Layout } from './components/Layout';
import { ShortcutProvider } from './components/shortcuts';
import { ToastProvider } from './components/toast';
import { t } from './i18n';
import { readAccountLink } from './lib/accounts';
import { AccountLinkPage } from './pages/AccountLinkPage';
import { AccountPage } from './pages/AccountPage';
import { AgentPage } from './pages/AgentPage';
import { AgentsPage } from './pages/AgentsPage';
import { DecisionPage } from './pages/DecisionPage';
import { AuditPage } from './pages/AuditPage';
import { CatalogDiffPage } from './pages/CatalogDiffPage';
import { CatalogHistoryPage } from './pages/CatalogHistoryPage';
import { CatalogPage } from './pages/CatalogPage';
import { CatalogsPage } from './pages/CatalogsPage';
import { ChatDecisionsPage } from './pages/ChatDecisionsPage';
import { DiffPage } from './pages/DiffPage';
import { HistoryPage } from './pages/HistoryPage';
import { LoginPage } from './pages/LoginPage';
import { MandatesPage } from './pages/MandatesPage';
import { InboxPage } from './pages/InboxPage';
import { PlanPage } from './pages/PlanPage';
import { ProjectPage } from './pages/ProjectPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { SpecPage } from './pages/SpecPage';
import { TaskPage } from './pages/TaskPage';
import { UsersPage } from './pages/UsersPage';
import { WorkspacePage } from './pages/WorkspacePage';

// CodeMirror is only needed in the editor; keep it out of the main chunk.
const DraftEditorPage = lazy(() => import('./pages/DraftEditorPage'));

export function App() {
  // One-time link pages (setup, invitation, password reset) work without a session (ADR-25).
  const link = readAccountLink(window.location);
  return link ? <AccountLinkPage link={link} /> : <SignedInApp />;
}

function SignedInApp() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 2,
    staleTime: 60_000,
  });

  if (me.isPending) return <Loading />;
  if (me.error) {
    if (me.error instanceof ApiError && me.error.status === 401) return <LoginPage />;
    return (
      <main id="main" className="login">
        <ErrorBox error={me.error} onRetry={() => void me.refetch()} />
      </main>
    );
  }

  return (
    <BrowserRouter>
      <ShortcutProvider>
        <ToastProvider>
          <Layout me={me.data}>
            <Suspense fallback={<Loading />}>
              <Routes>
                <Route path="/" element={<Navigate to="/projects" replace />} />
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/projects/:key" element={<ProjectPage />} />
                <Route path="/projects/:key/specs/:spec" element={<SpecPage />} />
                <Route
                  path="/projects/:key/specs/:spec/revisions/:n/edit"
                  element={<DraftEditorPage />}
                />
                <Route path="/projects/:key/specs/:spec/diff" element={<DiffPage />} />
                <Route path="/projects/:key/decisions/:adr" element={<DecisionPage />} />
                <Route path="/projects/:key/plans/:plan" element={<PlanPage />} />
                <Route path="/projects/:key/tasks/:task" element={<TaskPage />} />
                <Route path="/projects/:key/audit" element={<AuditPage />} />
                <Route path="/projects/:key/history/:objectType/*" element={<HistoryPage />} />
                <Route path="/inbox" element={<InboxPage />} />
                <Route path="/reviews" element={<Navigate to="/inbox" replace />} />
                <Route path="/chat-decisions" element={<ChatDecisionsPage />} />
                <Route path="/mandates" element={<MandatesPage />} />
                <Route path="/agents" element={<AgentsPage />} />
                <Route path="/agents/:id" element={<AgentPage />} />
                <Route path="/catalogs" element={<CatalogsPage />} />
                <Route path="/catalogs/:catalog" element={<CatalogPage />} />
                <Route path="/catalogs/:catalog/diff" element={<CatalogDiffPage />} />
                <Route path="/catalogs/:catalog/history" element={<CatalogHistoryPage />} />
                <Route path="/workspace" element={<WorkspacePage />} />
                <Route path="/users" element={<UsersPage me={me.data} />} />
                <Route path="/account" element={<AccountPage me={me.data} />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </Layout>
        </ToastProvider>
      </ShortcutProvider>
    </BrowserRouter>
  );
}

function NotFound() {
  return (
    <section>
      <h1>{t('error.notFound')}</h1>
      <Link to="/projects">{t('nav.projects')}</Link>
    </section>
  );
}
