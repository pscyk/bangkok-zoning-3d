import { createServer, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Ship the first plot as HTML so its map and analysis paint while React downloads.
function prerenderStudio(): Plugin {
  return {
    name: 'prerender-studio',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      async handler(html, context) {
        const server = await createServer({
          configFile: false,
          server: { middlewareMode: true, hmr: false, watch: null, ws: false },
          appType: 'custom',
        });
        try {
          const { renderInitialSite } = await server.ssrLoadModule('/src/prerender.tsx');
          const rendered = html.replace('<div id="root"></div>', () => `<div id="root">${renderInitialSite()}</div>`);
          return rendered.replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (tag, href) => {
            const entry = Object.values(context.bundle ?? {}).find(asset =>
              asset.type === 'asset' && href.endsWith('/' + asset.fileName)
            );
            return entry?.type === 'asset' ? `<style>${entry.source}</style>` : tag;
          });
        } finally {
          await server.close();
        }
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), prerenderStudio()],
  build: { target: 'es2022', sourcemap: false },
});
