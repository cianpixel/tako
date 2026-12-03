import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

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

function optimizeEmbeddedDist() {
  return {
    name: 'optimize-embedded-dist',
    closeBundle() {
      fs.mkdirSync(uiOutDir, { recursive: true });
      fs.writeFileSync(path.join(uiOutDir, '.gitkeep'), '');

      // Stamp deterministic SHA-256 `tako-ui-build` ID into index.html & ui-manifest.json
      // so remote browsers over Tako Hub P2P can detect when a PC has a newer UI bundle.
      const indexPath = path.join(uiOutDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        const rawHtml = fs.readFileSync(indexPath, 'utf8');
        const buildId = crypto.createHash('sha256').update(rawHtml).digest('hex').slice(0, 16);
        const stampedHtml = rawHtml.includes('name="tako-ui-build"')
          ? rawHtml
          : rawHtml.replace(
              '<head>',
              `<head>\n    <meta name="tako-ui-build" content="${buildId}" />`,
            );
        fs.writeFileSync(indexPath, stampedHtml, 'utf8');
        fs.writeFileSync(
          path.join(uiOutDir, 'ui-manifest.json'),
          JSON.stringify({ build_id: buildId }),
          'utf8',
        );
      }

      // Pre-gzip hashed JS/CSS/SVG assets so Go embeds compressed bytes (~1.1MB smaller binaries + faster LAN load)
      const assetsDir = path.join(uiOutDir, 'assets');
      if (!fs.existsSync(assetsDir)) return;
      for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!/\.(js|css|svg)$/i.test(entry.name)) continue;
        const full = path.join(assetsDir, entry.name);
        const raw = fs.readFileSync(full);
        if (raw.length < 1024) continue;
        const gz = zlib.gzipSync(raw, { level: 9 });
        if (gz.length < raw.length) {
          fs.writeFileSync(`${full}.gz`, gz);
          fs.unlinkSync(full);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), optimizeEmbeddedDist()],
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
