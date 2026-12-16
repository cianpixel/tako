import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const binary = process.env.TAKO_TEST_HUB_BINARY && path.resolve(process.env.TAKO_TEST_HUB_BINARY);

test('Windows CLI PATH changes are reversible and do not duplicate the entry', { skip: process.platform !== 'win32' }, () => {
  const script = path.join(root, 'apps/desktop/build/windows/installer/cli-path.ps1');
  const bin = 'C:\\Program Files\\Tako\\bin';
  const execute = (action, current) => execFileSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action,
    '-BinPath', bin, '-DryRun', '-CurrentPath', current,
  ], { encoding: 'utf8' }).trim();
  const original = 'C:\\Windows;C:\\Tools';
  const added = execute('Add', original);
  assert.equal(added, bin + ';' + original);
  assert.equal(execute('Add', added), added);
  assert.equal(execute('Remove', added), original);
});

test('shell installer verifies the release and preserves existing Hub data', { skip: process.platform !== 'linux' || !binary }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tako-install-test-'));
  try {
    const bin = path.join(dir, 'bin');
    const hub = path.join(dir, 'hub');
    const units = path.join(dir, 'units');
    fs.mkdirSync(bin);
    fs.mkdirSync(units);
    const tool = (name, content) => {
      const target = path.join(bin, name);
      fs.writeFileSync(target, content, { mode: 0o755 });
    };
    tool('id', '#!/bin/sh\necho "${MOCK_UID:-0}"\n');
    tool('uname', '#!/bin/sh\necho x86_64\n');
    tool('apt-get', '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MOCK_APT_LOG"\n');
    tool('curl', `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out=$2; shift 2; else shift; fi
done
case "$out" in */release.json) cp "$MOCK_RELEASE" "$out" ;; *) cp "$MOCK_BINARY" "$out" ;; esac
`);
    tool('jq', `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const release = JSON.parse(fs.readFileSync(args.at(-1), 'utf8'));
const filter = args.at(-2);
if (filter.includes('tag_name')) {
  if (release.draft || release.prerelease) process.exit(1);
  console.log(release.tag_name);
} else {
  const assets = release.assets.filter(x => x.name === args[args.indexOf('--arg') + 2]);
  if (assets.length !== 1) process.exit(1);
  const key = filter.includes('browser_download_url') ? 'browser_download_url' : filter.includes('digest') ? 'digest' : 'size';
  if (assets[0][key] == null) process.exit(1);
  console.log(assets[0][key]);
}
`);
    tool('systemctl', `#!/bin/sh
printf '%s\\n' "$*" >> "$MOCK_SYSTEMCTL_LOG"
if [ "$1" = show ]; then
  case "$*" in
    *FragmentPath*) [ "\${MOCK_EXISTING:-0}" = 1 ] && echo /mock/tako-hub.service ;;
    *ExecStart*) echo "/bin/sh $TAKO_HUB_INSTALL_DIR/start.sh" ;;
  esac
  exit 0
fi
if [ "$1" = restart ] && [ "\${MOCK_FAIL_RESTART:-0}" = 1 ] && [ ! -f "$MOCK_FAILURE_FILE" ]; then
  touch "$MOCK_FAILURE_FILE"
  exit 1
fi
exit 0
`);
    const data = fs.readFileSync(binary);
    const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim();
    const name = `Tako-${version}-linux-amd64-hub`;
    const release = path.join(dir, 'release.json');
    fs.writeFileSync(release, JSON.stringify({ tag_name: `v${version}`, assets: [{
      name, size: data.length, digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
      browser_download_url: `https://github.com/cianpixel/tako/releases/download/v${version}/${name}`,
    }] }));
    const env = { ...process.env, PATH: bin + ':' + process.env.PATH, MOCK_RELEASE: release, MOCK_BINARY: binary,
      TAKO_HUB_INSTALL_DIR: hub, TAKO_HUB_SERVICE_DIR: units, TAKO_HUB_COMMAND_DIR: path.join(dir, 'commands'), MOCK_FAILURE_FILE: path.join(dir, 'failed'),
      MOCK_APT_LOG: path.join(dir, 'apt.log'), MOCK_SYSTEMCTL_LOG: path.join(dir, 'systemctl.log') };
    const run = (extra = {}) => spawnSync('sh', [path.join(root, 'install.sh'), 'hub'], { env: { ...env, ...extra }, encoding: 'utf8' });
    const fresh = run();
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.match(fresh.stdout, /Admin Password/);
    assert.equal(fs.readlinkSync(path.join(env.TAKO_HUB_COMMAND_DIR, 'takohub')), path.join(hub, 'tako-hub'));
    assert.ok(fs.existsSync(path.join(hub, 'data', 'hub.sqlite')));
    assert.match(fs.readFileSync(path.join(units, 'tako-hub.service'), 'utf8'), /Restart=on-failure/);
    const database = fs.readFileSync(path.join(hub, 'data', 'hub.sqlite'));
    const reinstall = run({ MOCK_EXISTING: '1' });
    assert.equal(reinstall.status, 0, reinstall.stderr);
    assert.doesNotMatch(reinstall.stdout, /Admin Password/);
    assert.deepEqual(fs.readFileSync(path.join(hub, 'data', 'hub.sqlite')), database);
    const previous = path.join(dir, 'previous-binary');
    fs.writeFileSync(previous, 'previous binary');
    fs.renameSync(previous, path.join(hub, 'tako-hub'));
    const failure = run({ MOCK_EXISTING: '1', MOCK_FAIL_RESTART: '1' });
    assert.notEqual(failure.status, 0);
    assert.equal(fs.readFileSync(path.join(hub, 'tako-hub'), 'utf8'), 'previous binary');
    const corrupt = path.join(dir, 'corrupt');
    fs.writeFileSync(corrupt, 'bad download');
    assert.notEqual(run({ MOCK_BINARY: corrupt }).status, 0);
    assert.equal(fs.readFileSync(path.join(hub, 'tako-hub'), 'utf8'), 'previous binary');
    const debName = `Tako-${version}-linux-amd64.deb`;
    fs.writeFileSync(release, JSON.stringify({ tag_name: `v${version}`, assets: [{
      name: debName, size: data.length, digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
      browser_download_url: `https://github.com/cianpixel/tako/releases/download/v${version}/${debName}`,
    }] }));
    const desktop = spawnSync('sh', [path.join(root, 'install.sh'), 'desktop'], { env, encoding: 'utf8' });
    assert.equal(desktop.status, 0, desktop.stderr);
    assert.match(fs.readFileSync(env.MOCK_APT_LOG, 'utf8'), /install -y .*linux-amd64\.deb/);
    const autoDesktop = spawnSync('sh', [path.join(root, 'install.sh')], { env: {
      ...env, DISPLAY: ':0', WAYLAND_DISPLAY: '', SSH_CONNECTION: '', SSH_TTY: '',
    }, encoding: 'utf8' });
    assert.equal(autoDesktop.status, 0, autoDesktop.stderr);
    const serverDir = path.join(dir, 'server-files');
    const userHome = path.join(dir, 'user-home');
    fs.mkdirSync(serverDir);
    fs.mkdirSync(userHome);
    fs.writeFileSync(path.join(serverDir, 'tako'), `#!/bin/sh
case "$1" in
  --version) echo 'tako ${version} (linux/amd64)' ;;
  --help) echo 'tako daemon restart' ;;
  daemon) echo "$*" >> "$MOCK_RESTART_LOG" ;;
esac
`, { mode: 0o755 });
    const archive = path.join(dir, 'server.tar.gz');
    execFileSync('tar', ['-C', serverDir, '-czf', archive, 'tako']);
    const archiveData = fs.readFileSync(archive);
    const serverName = `Tako-${version}-linux-amd64-server.tar.gz`;
    fs.writeFileSync(release, JSON.stringify({ tag_name: `v${version}`, assets: [{
      name: serverName, size: archiveData.length,
      digest: 'sha256:' + createHash('sha256').update(archiveData).digest('hex'),
      browser_download_url: `https://github.com/cianpixel/tako/releases/download/v${version}/${serverName}`,
    }] }));
    const serviceCalls = fs.readFileSync(env.MOCK_SYSTEMCTL_LOG, 'utf8');
    const serverEnv = { ...env, HOME: userHome, MOCK_UID: '1000', MOCK_BINARY: archive, MOCK_RESTART_LOG: path.join(dir, 'restart.log') };
    const server = spawnSync('sh', [path.join(root, 'install.sh'), 'server'], { env: serverEnv, encoding: 'utf8' });
    assert.equal(server.status, 0, server.stderr);
    assert.equal(execFileSync(path.join(userHome, '.local/bin/tako'), ['--version'], { encoding: 'utf8' }).trim(), `tako ${version} (linux/amd64)`);
    assert.equal(fs.readFileSync(serverEnv.MOCK_RESTART_LOG, 'utf8').trim(), 'daemon restart');
    const skipRestart = spawnSync('sh', [path.join(root, 'install.sh'), 'server'], { env: { ...serverEnv, TAKO_INSTALL_SKIP_RESTART: '1' }, encoding: 'utf8' });
    assert.equal(skipRestart.status, 0, skipRestart.stderr);
    assert.equal(fs.readFileSync(serverEnv.MOCK_RESTART_LOG, 'utf8').trim(), 'daemon restart');
    assert.equal(fs.readFileSync(env.MOCK_SYSTEMCTL_LOG, 'utf8'), serviceCalls, 'server install must not create a service');
    const autoServer = spawnSync('sh', [path.join(root, 'install.sh')], { env: {
      ...serverEnv, SSH_CONNECTION: 'remote', DISPLAY: ':0',
    }, encoding: 'utf8' });
    assert.equal(autoServer.status, 0, autoServer.stderr);
    for (const [shell, files] of [
      ['/bin/bash', ['.bashrc', '.profile']],
      ['/bin/zsh', ['.zshrc']],
      ['/usr/bin/fish', ['.config/fish/config.fish']],
    ]) {
      const shellHome = path.join(dir, path.basename(shell) + '-home');
      fs.mkdirSync(shellHome);
      const shellEnv = { ...serverEnv, HOME: shellHome, SHELL: shell, XDG_CONFIG_HOME: path.join(shellHome, '.config'), ZDOTDIR: shellHome };
      for (let i = 0; i < 2; i++) {
        const result = spawnSync('sh', [path.join(root, 'install.sh'), 'server'], { env: shellEnv, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
      }
      for (const name of files) {
        const content = fs.readFileSync(path.join(shellHome, name), 'utf8');
        assert.equal(content.split('# Tako: add ~/.local/bin to PATH').length - 1, 1, `${shell}: duplicate PATH entry`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
