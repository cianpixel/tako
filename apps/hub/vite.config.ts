import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { embeddedDist } from '../../scripts/vite-embedded.mts';
const outDir = path.resolve(import.meta.dirname, '../../internal/hubembed/dist');
export default defineConfig({
  resolve: { alias: { '/@tako-remote': path.resolve(import.meta.dirname, '../../packages/remote/src') } },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'hub-dependency-boundary',
      generateBundle(_options, bundle) {
        for (const item of Object.values(bundle)) {
          if (item.type !== 'chunk') continue;
          for (const id of Object.keys(item.modules)) {
            const file = id.replaceAll('\\', '/');
            if (
              /node_modules\/(?:@xterm|monaco-editor)\//.test(file) ||
              (file.includes('/apps/ui/src/') && !file.endsWith('/components/TakoLogo.tsx'))
            )
              throw new Error('Hub must not bundle workspace code: ' + file);
          }
        }
      },
    },
    embeddedDist(outDir),
  ],
  build: { outDir, emptyOutDir: true, minify: 'oxc' },
  server: {
    port: 5185,
    proxy: {
      '/api/hub': {
        target: process.env.TAKO_HUB_DEV_ORIGIN || 'http://127.0.0.1:8088',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
