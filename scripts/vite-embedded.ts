import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export function embeddedDist(outDir: string) {
  const startupAssets: Record<string, number> = {};
  return {
    name: 'embedded-dist',
    generateBundle(_options: unknown, bundle: Record<string, any>) {
      const visit = (name: string) => {
        if (name in startupAssets) return;
        const item = bundle[name];
        if (!item) return;
        startupAssets[name] = Buffer.byteLength(item.type === 'chunk' ? item.code : item.source);
        if (item.type === 'chunk') {
          item.imports.forEach(visit);
          item.viteMetadata?.importedCss?.forEach(visit);
        }
      };
      for (const item of Object.values(bundle))
        if (item.type === 'chunk' && item.isEntry) visit(item.fileName);
    },
    closeBundle() {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, '.gitkeep'), '');
      const indexPath = path.join(outDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        // Vite can still rewrite module preload helpers after generateBundle.
        // Measure final files before gzip, exactly as the PC transmits them.
        for (const name of Object.keys(startupAssets))
          startupAssets[name] = fs.statSync(path.join(outDir, name)).size;
        const raw = fs.readFileSync(indexPath, 'utf8');
        const buildID = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
        fs.writeFileSync(
          indexPath,
          raw.replace('<head>', `<head>\n<meta name="tako-ui-build" content="${buildID}" />`),
        );
        fs.writeFileSync(
          path.join(outDir, 'ui-manifest.json'),
          JSON.stringify({ build_id: buildID, startup_assets: startupAssets }),
        );
      }
      const assets = path.join(outDir, 'assets');
      if (!fs.existsSync(assets)) return;
      for (const name of fs.readdirSync(assets)) {
        if (!/\.(js|css|svg)$/.test(name)) continue;
        const file = path.join(assets, name),
          raw = fs.readFileSync(file);
        if (raw.length < 1024) continue;
        const compressed = zlib.gzipSync(raw, { level: 9 });
        if (compressed.length < raw.length) {
          fs.writeFileSync(file + '.gz', compressed);
          fs.unlinkSync(file);
        }
      }
    },
  };
}
