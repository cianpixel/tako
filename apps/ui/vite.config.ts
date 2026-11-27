import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import os from 'os';
import path from 'path';

function readDaemonInfo(): { addr: string; local_token: string } | null {
  try {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const infoPath = path.join(localAppData, 'tako', 'daemon.json');
    return JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  } catch {
    return null;
  }
}

const uiOutDir = path.resolve(__dirname, '../../internal/uiembed/dist');

function preserveDistGitkeep() {
  return {
    name: 'preserve-dist-gitkeep',
    closeBundle() {
      fs.mkdirSync(uiOutDir, { recursive: true });
      fs.writeFileSync(path.join(uiOutDir, '.gitkeep'), '');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), preserveDistGitkeep()],
  build: {
    outDir: uiOutDir,
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          xterm: ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-webgl'],
          tanstack: ['@tanstack/react-query', '@tanstack/react-virtual'],
          icons: ['lucide-react'],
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
