import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ignored = new Set(['node_modules', '.git']);
export function fingerprint(root, inputs, salt = '') {
  const hash = crypto.createHash('sha256').update(salt);
  function visit(relative) {
    const file = path.resolve(root, relative);
    if (!fs.existsSync(file)) {
      hash.update(`missing:${relative}\0`);
      return;
    }
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) {
        if (!ignored.has(name) && !name.endsWith('.tsbuildinfo')) visit(path.join(relative, name));
      }
    } else {
      hash.update(relative.replaceAll('\\', '/') + '\0');
      hash.update(fs.readFileSync(file));
      hash.update('\0');
    }
  }
  inputs.forEach(visit);
  return hash.digest('hex');
}

export async function cachedBuild({ root, inputs, outputs, cacheFile, salt, force, build }) {
  const input = fingerprint(root, inputs, salt);
  let previous;
  try {
    previous = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {}
  const complete = outputs.every((file) => fs.existsSync(path.resolve(root, file)));
  if (
    !force &&
    complete &&
    previous?.input === input &&
    previous.output === fingerprint(root, outputs)
  )
    return false;
  // Never retain a successful marker after a partial or failed build.
  fs.rmSync(cacheFile, { force: true });
  await build();
  if (!outputs.every((file) => fs.existsSync(path.resolve(root, file))))
    throw new Error('Build output missing');
  if (fingerprint(root, inputs, salt) !== input) {
    console.log('[Tako Build] Inputs changed during build; next build will run again.');
    return true;
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ input, output: fingerprint(root, outputs) }));
  return true;
}
