import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { embeddedDist } from './vite-embedded.mts';

test('embedded build awaits all compressed assets and preserves decoded contents and manifest sizes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tako-embedded-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(path.join(root, 'index.html'), '<html><head></head></html>');
  const bundle = {};
  const contents = new Map();
  for (let index = 0; index < 8; index++) {
    const name = `assets/chunk-${index}.js`;
    const code = `export const value = '${'repeatable content '.repeat(1000)}';`;
    contents.set(name, code);
    fs.writeFileSync(path.join(root, name), code);
    bundle[name] = { type: 'chunk', fileName: name, code, imports: [], isEntry: true };
  }
  fs.writeFileSync(path.join(root, 'assets/small.js'), 'small');
  const plugin = embeddedDist(root);
  plugin.generateBundle({}, bundle);
  await plugin.closeBundle();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'ui-manifest.json')));
  for (const [name, code] of contents) {
    assert.equal(fs.existsSync(path.join(root, name)), false);
    assert.equal(gunzipSync(fs.readFileSync(path.join(root, name + '.gz'))).toString(), code);
    assert.equal(manifest.startup_assets[name], Buffer.byteLength(code));
  }
  assert.equal(fs.readFileSync(path.join(root, 'assets/small.js'), 'utf8'), 'small');
  assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), new RegExp(manifest.build_id));
});
