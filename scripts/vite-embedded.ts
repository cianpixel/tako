import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export function embeddedDist(outDir: string) {
  return {
    name: 'embedded-dist',
    closeBundle() {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, '.gitkeep'), '');
      const indexPath = path.join(outDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        const raw = fs.readFileSync(indexPath, 'utf8');
        const buildID = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
        fs.writeFileSync(
          indexPath,
          raw.replace('<head>', `<head>\n<meta name="tako-ui-build" content="${buildID}" />`),
        );
        fs.writeFileSync(
          path.join(outDir, 'ui-manifest.json'),
          JSON.stringify({ build_id: buildID }),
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
