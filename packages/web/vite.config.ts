import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The server serves dist/ and handles the SPA fallback. In dev, API and auth calls are
// proxied to a locally running server.
const target = 'http://localhost:3000';

/**
 * Preloads the main UI font (Atkinson Hyperlegible Next: one variable woff2 with all
 * weights) so text does not reflow after the CSS arrives. The mono font loads on demand.
 */
function preloadMainFont(): Plugin {
  return {
    name: 'spechub-preload-main-font',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const font = Object.values(ctx.bundle ?? {}).find(
          (f) => f.type === 'asset' && /atkinson-hyperlegible-next[^/]*\.woff2$/.test(f.fileName),
        );
        if (!font) return [];
        return [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              href: `/${font.fileName}`,
              as: 'font',
              type: 'font/woff2',
              crossorigin: '',
            },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), preloadMainFont()],
  // The lazily loaded editor chunk (CodeMirror + Markdown language incl. embedded HTML/JS)
  // is ~180 kB gzip; the main chunk stays below that.
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 600 },
  server: {
    proxy: { '/api': target, '/auth': target, '/health': target, '/ready': target },
  },
});
