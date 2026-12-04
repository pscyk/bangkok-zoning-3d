import { createServer, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Prerender the analysis and start fetching the live map in parallel with React.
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
          const map = Object.values(context.bundle ?? {}).find(chunk =>
            chunk.type === 'chunk' && chunk.facadeModuleId?.endsWith('/map/BangkokMap3D.tsx')
          );
          const entryScript = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/)?.[1];
          let page = rendered;
          if (map && entryScript) {
            const assets = entryScript.slice(0, entryScript.lastIndexOf('/') + 1);
            const name = map.fileName.slice(map.fileName.lastIndexOf('/') + 1);
            page = rendered.replace('</head>', `<link rel="modulepreload" crossorigin href="${assets}${name}"></head>`);
          }
          return page.replace(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (tag, href) => {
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
