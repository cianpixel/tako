import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {embeddedDist} from '../../scripts/vite-embedded.mts';

function readDaemonInfo(): { addr: string; local_token: string } | null {
  try {
    const takoHome = process.env.TAKO_HOME?.trim() || path.join(os.homedir(), '.tako');
    const infoPath = path.join(takoHome, 'daemon.json');
    return JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  } catch {
    return null;
  }
}

const uiOutDir = path.resolve(import.meta.dirname, '../../internal/uiembed/dist');

export default defineConfig({
  base: './',
  resolve: {alias: {'/@tako-hub': path.resolve(import.meta.dirname, '../hub/src')}},
  plugins: [react(), tailwindcss(), embeddedDist(uiOutDir)],
  build: {
    minify: 'oxc',
    outDir: uiOutDir,
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'xterm', test: /node_modules[\\/]@xterm[\\/]/ },
            { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/]/ },
            { name: 'icons', test: /node_modules[\\/]lucide-react[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:47821',
        changeOrigin: true,
        ws: true,
        configure: (proxy) => {
          const injectAuth = ( proxyReq: { setHeader: (name: string, value: string) => void } ) => {
            const info = readDaemonInfo();
            if (info?.local_token) {
              proxyReq.setHeader('Authorization', `Bearer ${info.local_token}`);
            }
          };
          proxy.on('proxyReq', injectAuth);
          proxy.on('proxyReqWs', injectAuth);
        },
      },
      '/auth': {
        target: 'http://127.0.0.1:47821',
        changeOrigin: true,
      },
    },
  },
});
