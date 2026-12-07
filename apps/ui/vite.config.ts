import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {embeddedDist} from '../../scripts/vite-embedded';

function readDaemonInfo(): { addr: string; local_token: string } | null {
  try {
    const takoHome = process.env.TAKO_HOME?.trim() || path.join(os.homedir(), '.tako');
    const infoPath = path.join(takoHome, 'daemon.json');
    return JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  } catch {
    return null;
  }
}

const uiOutDir = path.resolve(__dirname, '../../internal/uiembed/dist');

export default defineConfig({
  base: './',
  resolve: {alias: {'/@tako-hub': path.resolve(__dirname, '../hub/src')}},
  plugins: [react(), tailwindcss(), embeddedDist(uiOutDir)],
  build: {
    outDir: uiOutDir,
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@xterm/')) return 'xterm';
          if (id.includes('node_modules/@tanstack/')) return 'tanstack';
          if (id.includes('node_modules/lucide-react/')) return 'icons';
          return undefined;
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
