import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The server serves dist/ and handles the SPA fallback. In dev, API and auth calls are
// proxied to a locally running server.
const target = 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  // The lazily loaded editor chunk (CodeMirror + Markdown language incl. embedded HTML/JS)
  // is ~180 kB gzip; the main chunk stays below that.
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 600 },
  server: {
    proxy: { '/api': target, '/auth': target, '/health': target, '/ready': target },
  },
});
