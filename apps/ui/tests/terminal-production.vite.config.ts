import path from 'node:path';
import original from '../vite.config.ts';

// Same dependency resolution, minifier, target and xterm chunk as release UI.
// Only the entry/output change; never run embeddedDist over the test output.
export default {
  ...original,
  plugins: original.plugins.slice(0, -1),
  build: {
    ...original.build,
    outDir: path.resolve(import.meta.dirname, '../../../output/terminal-production-test'),
    emptyOutDir: true,
    rolldownOptions: {
      ...original.build.rolldownOptions,
      input: [
        path.resolve(import.meta.dirname, 'fixtures/terminal-startup.html'),
        path.resolve(import.meta.dirname, 'fixtures/deferred-startup.html'),
        path.resolve(import.meta.dirname, 'fixtures/app-startup-performance.html'),
        path.resolve(import.meta.dirname, 'fixtures/diff-first-paint.html'),
      ],
    },
  },
};
