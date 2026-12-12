import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'output/linux-amd64');
fs.mkdirSync(output, { recursive: true });

const binary = path.join(output, 'tako-hub');
const build = spawnSync(
  'go',
  ['build', '-trimpath', '-ldflags', '-s -w', '-o', binary, './cmd/tako-hub'],
  {
    cwd: root,
    env: { ...process.env, GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0' },
    stdio: 'inherit',
  },
);
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);

const header = Buffer.alloc(20);
const fd = fs.openSync(binary, 'r');
try {
  fs.readSync(fd, header, 0, header.length, 0);
} finally {
  fs.closeSync(fd);
}
if (header.subarray(0, 4).toString('hex') !== '7f454c46' || header.readUInt16LE(18) !== 62)
  throw new Error('Expected a Linux amd64 executable');

fs.copyFileSync(path.join(root, 'LICENSE'), path.join(output, 'LICENSE'));
fs.copyFileSync(path.join(root, 'deploy/linux/start.sh'), path.join(output, 'start.sh'));
fs.copyFileSync(path.join(root, 'deploy/linux/install.sh'), path.join(output, 'install.sh'));
console.log('Linux amd64 Hub binary:', binary);
console.log('Linux startup script:', path.join(output, 'start.sh'));
console.log('Linux installer:', path.join(output, 'install.sh'));
