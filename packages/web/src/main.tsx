import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './api/client';
import { App } from './App';
import { initLocale } from './i18n';
import { applyTheme, loadTheme } from './lib/theme';
import './styles/tokens.css';
import './styles.css';

initLocale();
applyTheme(loadTheme());

// An expired session surfaces as 401 anywhere: re-check /auth/me, which shows the login page.
const onError = (err: unknown) => {
  if (err instanceof ApiError && err.status === 401)
    void queryClient.invalidateQueries({ queryKey: ['me'] });
};

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err, query) => query.queryKey[0] !== 'me' && onError(err),
  }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Do not retry client errors (4xx); they will not go away by themselves.
      retry: (count, err) =>
        !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
