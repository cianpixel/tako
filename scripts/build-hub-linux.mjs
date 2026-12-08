import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const full = path.join(root, 'output/botkeep-linux-amd64');
const web = path.join(root, 'output/botkeep-web-upload');
fs.mkdirSync(full, { recursive: true });
fs.mkdirSync(web, { recursive: true });
for (const output of [full, web]) {
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE'));
}
const binary = path.join(full, 'tako-hub');
const build = spawnSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', binary, './cmd/tako-hub'], {
  cwd: root,
  env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0' },
  stdio: 'inherit',
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);
const raw = fs.readFileSync(binary);
if (raw.subarray(0, 4).toString('hex') !== '7f454c46' || raw.readUInt16LE(18) !== 62)
  throw new Error('Expected a Linux amd64 executable');
const compressed = gzipSync(raw, { level: 9 });
fs.writeFileSync(binary + '.gz', compressed);
// Remove only generated parts so a smaller new build cannot retain old tails.
for (const name of fs.readdirSync(web))
  if (/^tako-hub\.gz\.part\d+$/.test(name)) fs.unlinkSync(path.join(web, name));
const parts = [];
for (let offset = 0; offset < compressed.length; offset += 3_000_000) {
  const name = `tako-hub.gz.part${String(parts.length + 1).padStart(2, '0')}`;
  fs.writeFileSync(path.join(web, name), compressed.subarray(offset, offset + 3_000_000));
  parts.push(name);
}
const joined = Buffer.concat(parts.map(name => fs.readFileSync(path.join(web, name))));
if (!gunzipSync(joined).equals(raw)) throw new Error('Split package verification failed');
const start = fs.readFileSync(path.join(root, 'deploy/botkeep/start.sh'), 'utf8').replaceAll('\r\n', '\n');
fs.writeFileSync(path.join(full, 'start.sh'), start);
fs.copyFileSync(path.join(root, 'deploy/botkeep/README.md'), path.join(full, 'README.md'));
const checks = parts.map(name => `[ -f './${name}' ] || { echo 'Missing ${name}' >&2; exit 1; }`).join('\n');
const unpack = `command -v gzip >/dev/null 2>&1 || { echo 'gzip is required' >&2; exit 1; }
${checks}
hub_tmp=$(mktemp ./tako-hub.XXXXXX)
trap 'rm -f "$hub_tmp"' EXIT HUP INT TERM
cat ${parts.map(name => `'./${name}'`).join(' ')} | gzip -d > "$hub_tmp"
chmod +x "$hub_tmp"
mv -f "$hub_tmp" ./tako-hub
trap - EXIT HUP INT TERM
`;
fs.writeFileSync(path.join(web, 'start.sh'), start.replace('mkdir -p data', unpack + 'mkdir -p data'));
console.log('Linux binary + SFTP files:', full);
console.log('Web upload files (each below 4 MB):', web);
for (const name of [...parts, 'start.sh']) {
  const size = fs.statSync(path.join(web, name)).size;
  if (size >= 4_000_000) throw new Error('Web upload file exceeds limit: ' + name);
  console.log(`  ${name}: ${size} bytes`);
}
console.log('Binary SHA256:', createHash('sha256').update(raw).digest('hex'));
