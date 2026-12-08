import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedBuild } from './build-cache.mjs';

const root = path.resolve(import.meta.dirname, '..');
const started = performance.now();
const built = await cachedBuild({
  root,
  inputs: [
    'apps/ui/src',
    'apps/ui/public',
    'apps/ui/index.html',
    'apps/ui/package.json',
    'apps/ui/tsconfig.json',
    'apps/ui/vite.config.ts',
    'apps/hub/src',
    'packages/remote',
    'scripts/vite-embedded.mts',
    'scripts/build-ui.mjs',
    'scripts/build-cache.mjs',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.npmrc',
    'apps/ui/.env',
    'apps/ui/.env.local',
    'apps/ui/.env.production',
    'apps/ui/.env.production.local',
  ],
  outputs: ['internal/uiembed/dist'],
  cacheFile: path.join(root, 'output/build-cache/ui.json'),
  salt: JSON.stringify({
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => /^(VITE_|NODE_ENV$|NODE_OPTIONS$)/.test(key)),
    ),
  }),
  force: process.argv.includes('--force'),
  build() {
    // Arguments are fixed, never interpolated from shell/user data.
    const result =
      process.platform === 'win32'
        ? spawnSync('cmd.exe', ['/d', '/c', 'pnpm --filter @tako/ui build'], {
            cwd: root,
            stdio: 'inherit',
          })
        : spawnSync('pnpm', ['--filter', '@tako/ui', 'build'], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`UI build failed (${result.status})`);
  },
});
console.log(
  `[Tako Build] UI ${built ? 'built' : 'unchanged; reusing verified output'} (${((performance.now() - started) / 1000).toFixed(2)}s)`,
);
