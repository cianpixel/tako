import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
const hub = new URL('../../../internal/hubembed/dist/', import.meta.url);
const app = new URL('../../../internal/uiembed/dist/', import.meta.url);
// This test runs after both independent frontend builds.
test('Hub output contains only the portal and its loader', () => {
  const assets = readdirSync(new URL('assets/', hub));
  assert.ok(assets.some((name) => name.endsWith('.js.gz')));
  assert.ok(!assets.some((name) => /monaco|xterm|worker|codicon|NerdFont/i.test(name)));
  assert.ok(existsSync(new URL('sw.js', hub)));
  assert.ok(!existsSync(new URL('sw.js', app)), 'PC UI does not own the Hub worker');
  const hubManifest = JSON.parse(readFileSync(new URL('ui-manifest.json', hub), 'utf8'));
  const appManifest = JSON.parse(readFileSync(new URL('ui-manifest.json', app), 'utf8'));
  assert.notEqual(hubManifest.build_id, appManifest.build_id);
  for (const [name, size] of Object.entries(appManifest.startup_assets)) {
    const file = new URL(name, app);
    const raw = existsSync(file)
      ? readFileSync(file)
      : gunzipSync(readFileSync(new URL(name + '.gz', app)));
    assert.equal(raw.byteLength, size, 'progress totals must match transferred asset bytes');
  }
  assert.ok(Object.keys(appManifest.startup_assets).some((name) => name.endsWith('.css')));
  assert.ok(
    !Object.keys(appManifest.startup_assets).some((name) =>
      /worker|FileViewerPane|CodeMirrorSurface/.test(name),
    ),
    'do not download lazy editors just for progress',
  );
  assert.match(
    readFileSync(new URL('index.html', app), 'utf8'),
    /src="\.\/assets\//,
    'app entry supports its own iframe namespace',
  );
});
