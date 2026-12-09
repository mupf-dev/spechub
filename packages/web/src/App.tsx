import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api/client';
import { ErrorBox, Loading } from './components/common';
import { Layout } from './components/Layout';
import { ShortcutProvider } from './components/shortcuts';
import { ToastProvider } from './components/toast';
import { t } from './i18n';
import { AgentPage } from './pages/AgentPage';
import { AgentsPage } from './pages/AgentsPage';
import { DecisionPage } from './pages/DecisionPage';
import { AuditPage } from './pages/AuditPage';
import { ChatDecisionsPage } from './pages/ChatDecisionsPage';
import { DiffPage } from './pages/DiffPage';
import { HistoryPage } from './pages/HistoryPage';
import { LoginPage } from './pages/LoginPage';
import { MandatesPage } from './pages/MandatesPage';
import { MyReviewsPage } from './pages/MyReviewsPage';
import { PlanPage } from './pages/PlanPage';
import { ProjectPage } from './pages/ProjectPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { SpecPage } from './pages/SpecPage';
import { TaskPage } from './pages/TaskPage';

// CodeMirror is only needed in the editor; keep it out of the main chunk.
const DraftEditorPage = lazy(() => import('./pages/DraftEditorPage'));

export function App() {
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
                <Route path="/reviews" element={<MyReviewsPage />} />
                <Route path="/chat-decisions" element={<ChatDecisionsPage />} />
                <Route path="/mandates" element={<MandatesPage />} />
                <Route path="/agents" element={<AgentsPage />} />
                <Route path="/agents/:id" element={<AgentPage />} />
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
