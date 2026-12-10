# Contributing to Tako

[English](CONTRIBUTING.md) | [Tiếng Việt](CONTRIBUTING.vi.md)

Tako uses the [MIT License](LICENSE). Contributions should use the same license;
preserve the applicable copyright and license notices for third-party material.

## Development

Use the toolchain versions pinned in `go.mod`, `apps/desktop/go.mod` and
`package.json`. Install dependencies with `pnpm install --frozen-lockfile`, then
run `pnpm dev` on Windows. Provider CLIs are separate installations. Use test
accounts and temporary projects when exercising account or terminal workflows.

Windows pnpm scripts use `scripts/run-powershell.mjs` to launch Windows PowerShell
with its own module search paths. This also supports pnpm launched from PowerShell
7 in CI without changing the calling shell's environment.

The PC UI (`apps/ui`) and Hub portal (`apps/hub`) are independent. Build both
before testing changes to the connection loader or embedded assets:

```powershell
pnpm build:ui
pnpm build:hub:ui
node --test "apps/ui/tests/*.test.mjs"
node --test "apps/hub/tests/*.test.mjs"
node --test "scripts/*.test.mjs"
node --test "deploy/cloudflare-hub/*.test.mjs"
go test ./...
go vet ./...
go run ./tools/deps verify
```

The desktop shell is a separate Go module:

```powershell
Push-Location apps/desktop
try { go test ./... } finally { Pop-Location }
```

CI checks bundled ConPTY and builds one Windows installer, matching `pnpm build:win`.
See the [testing guides](docs/README.md) for browser and manual checks.
Tests ending in `.browser.js` need their documented browser harness; the Node test
commands above do not run them.

Network integration tests are opt-in because they open listening sockets and can
trigger Windows Firewall prompts:

```powershell
go test -tags=p2p_network_tests ./internal/p2p
```

## Changes and review

- Keep changes focused and explain the user-visible behavior and validation.
- Preserve account isolation, native provider history and terminal ownership rules.
- Add regression coverage when fixing behavior; update operational docs when commands change.
- Keep generated frontend bundles, binaries, databases, logs and credentials out of Git.
- Use LF line endings. Preserve upstream license files, archives and patches verbatim.
- Update dependency manifests and notices together; do not modify pinned third-party
  files merely to satisfy formatting tools. See [dependency maintenance](docs/dependencies.md).
- When changing bilingual documentation, update both versions or note which translation needs updating and the source commit. The unsuffixed file is the source, except `docs/security/remote-tailscale-guide.md`, whose source is Vietnamese.

Issue reports should include the version or commit, Windows version, connection
type, reproduction steps and expected behavior. Redact tokens, account identifiers,
private paths and terminal contents before attaching logs or screenshots.
