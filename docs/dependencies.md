# Maintaining terminal dependencies

The standard Windows build/dev scripts enable `bundled_conpty` by default to
embed Microsoft's runtime with SIXEL/Kitty passthrough. Pass `-SystemConPTY`
to opt out; untagged direct Go builds also use the system runtime.
Linux and macOS use native PTYs without ConPTY assets.

## Layout

- `internal/conptyruntime/system_windows.go`: untagged Go builds, no embedded assets.
- `internal/conptyruntime/bundled_windows.go`: default scripted builds, extraction and loading.
- `internal/conptyruntime/assets/conpty-<version>.nupkg`: original NuGet archive.
- `internal/conptyruntime/manifest.json`: version, source URL, archive SHA-256,
  architecture payload hashes and Microsoft license provenance.
- `third_party/go-pty/upstream.json`: module version, upstream commit, module ZIP
  SHA-256 and copied source file list.
- `third_party/go-pty/tako.patch`: source changes against the pinned upstream.

Bundled builds check the archive and payload hashes before loading the DLL.
System ConPTY binaries embed neither the archive nor the runtime manifest.

## Verify and update

Requires Go matching `go.mod` and Git. The tool uses only Go's standard library.
Building the UI and collecting
its licenses also requires Node, pnpm and an existing `pnpm install`.

```powershell
go run ./tools/deps verify
go test ./tools/deps
```

Verification obtains the pinned module through Go's checksum database, checks
the ZIP hash and commit, applies `tako.patch` in a temporary Git repository and
compares every managed source file. Extra files, unrecorded edits and mismatched
root/desktop module versions fail verification. The runtime verifier also checks
the NuGet identity/version/MIT declaration and all three architecture payloads.

Obtain the runtime checksum independently, then run:

```powershell
go run ./tools/deps runtime-update --version <version> --sha256 <64-hex-digits>
```

The updater downloads from Microsoft's official NuGet flat-container endpoint
and validates everything before writing the asset and manifest. Only the old
known asset file is removed. Review upstream release notes and license changes;
update the pinned license source/hash when needed. Network/validation failures
leave files untouched. An interrupted filesystem write can be repaired by
rerunning the command and verification.

For go-pty upgrades, use `go mod download -json` to obtain the candidate and record
its version, commit and ZIP hash in `upstream.json`. Refresh the listed upstream
files, reapply/review local changes, regenerate `tako.patch`, and update the
required version in both Go modules. Patch conflicts require manual review.

```powershell
go test ./...
go test -tags bundled_conpty ./...
```

## Distribution and CI

P2P network integration tests are temporarily opt-in: default `go test ./...`
keeps the relay queue/route-parsing unit tests but excludes WebRTC, direct-route
and browser-relay integration tests that can open sockets and trigger Windows
Firewall prompts. Run them explicitly when needed with
`go test -tags=p2p_network_tests ./internal/p2p`. This changes test execution only;
the app's remote connection features remain enabled.

`scripts/build-all.ps1` verifies pins before building. With `-Installer` (also
used by `pnpm build:win`), it creates `dist/Tako-<version>-<arch>-setup.exe`.
The installer includes `THIRD_PARTY_NOTICES.txt`, JSON inventory and license
texts under `notices/`. The build does not create a portable ZIP.
The build log reports the selected runtime mode. Both modes use the same
installer filename; a later build replaces the previous file.

Builds are incremental by default. `pnpm build:ui` and `pnpm ui:build` hash UI
sources, shared imports, lockfiles, production env files and Vite environment
variables, then verify the existing output before reusing it. Missing or modified
output forces a rebuild. Concurrent input edits never produce a reusable cache
entry. `pnpm build` and `pnpm build:win` use the same UI cache; raw
`pnpm --filter @tako/ui build` always runs TypeScript and Vite.

Windows icon/manifest resources and the WebView2 bootstrapper are cached with
SHA-256 integrity checks. Installer reuse additionally checks the binary, NSIS
version, installer scripts/icon and the freshly collected notice contents.
Dependency verification and notice collection still run on release builds.
The installer is written directly to its final distribution path, and temporary
notice copies are removed after successful packaging. Gzip runs with two bounded
asynchronous compression tasks; release compression levels and app features stay
the same. Existing desktop processes are stopped only if a changed executable must be
published, after compilation succeeds; an unchanged build keeps them running.

Use `pnpm build:force` to bypass the UI/resource caches, or pass `-Force` to
`scripts/build-all.ps1` / `scripts/build-desktop.ps1` (including installer and
bootstrapper refresh). `pnpm build:clean` also forces regeneration. Build cache
metadata/resources live under ignored `output/build-cache/`; deleting that
directory is safe and does not delete Go's compiler cache. Scripts never use
`go clean -cache`. Test cache invalidation with
`node --test scripts/build-cache.test.mjs`.

The collector copies Tako's root MIT `LICENSE` into the notice output, so Windows
installers include the application license alongside third-party notices.
It inventories runtime Go packages, the Go runtime, shipped fonts and pnpm production
dependencies. Windows desktop dependencies are included with `--desktop`.
Bundled releases also include Microsoft's license and manifest. Missing license
texts fail packaging. `go-localereader v0.0.1` omits its license file; its
supplement in `third_party/licenses` records an immutable source and checksum.

```powershell
go run ./tools/deps notices --output dist/fresh-notices --desktop --bundled
```

Output must be new or empty. Omit `--bundled` for system builds and `--desktop`
for CLI-only builds. Direct `go build` does not package notices; distribute the
whole generated directory alongside the executable. For direct packaging, pass a fresh generated notice directory to
`scripts/build-desktop.ps1 -Installer -NoticePath <directory>`.

GitHub Actions verifies dependency pins, tests the frontend and Go packages with
bundled ConPTY, and runs `pnpm build:win` in a single `windows-latest` job.
It uploads one NSIS installer (`Tako-<version>-<arch>-setup.exe`) directly,
with the Wails desktop binary and third-party notices included inside.
System ConPTY checks are left to explicit local validation. CI can run on a push,
pull request, or manual dispatch.

## Desktop and frontend toolchain

App and Hub use Vite 8.4.1 / Oxc with React plugin 6.3.1. The pinned xterm is
unmodified; the production terminal fixture covers Antigravity DECRQM startup.
`pnpm install --frozen-lockfile` installs the exact tested dependency graph.

The December 7, 2026 dependency refresh uses Node 26.14.0, pnpm 12.26.0,
Go 1.27.4, TypeScript 7.0.2, React 19.3.1, Tailwind 4.3.5 and Lucide 1.88.0.
The root package pins pnpm and a pnpm-managed Node runtime; run frontend scripts
through pnpm so they use that runtime. Installing does not replace the system
Node executable. Both Go modules declare the tested Go version.

TypeScript 7's native checker no longer includes the old `transpileModule` API.
VM-based unit/interoperability tests use the small esbuild helper under
`apps/ui/tests/helpers`; application bundling/minification still uses Oxc.
Vite client types explicitly declare CSS side-effect imports for the checker.

The CLI uses Bubble Tea 2.2.0 / Lip Gloss 2.1.1 with `KeyPressMsg` and the v2
`View`/alternate-screen API. Backend updates include SQLite 1.64.0,
WebSocket 1.8.16, fsnotify 1.10.1 and the current Pion dependencies. Dependency
versions in parent modules supersede the unchanged go-pty fork's constraints.
The fork's upstream 0.2.3, xterm beta/addons and stable ConPTY 1.25.261109001
were already current and retain their verified pins. Dependency major versions
required internally by upstream libraries remain governed by those libraries.

CI actions are pinned to the verified commit of each latest stable release.
After future upgrades, check registries again, update both Go module graphs,
run unit/browser terminal regressions, verify fork/runtime provenance, and
regenerate release notices and installers.

Desktop uses Wails 3.1.0 in its own Go module. `scripts/build-desktop.ps1` calls
the pinned Wails 3 resource/bootstrapper generators and Go's Windows compiler;
`build-all.ps1 -Installer` retains the existing NSIS options, notices and output
location. `pnpm dev` uses the same Wails 3 wrapper and opts into DevTools.

The workspace UI stays on the authenticated loopback daemon origin, preserving
HTTP/WebSocket behavior. A small `takoDesktop` facade uses Wails 3's
`RawMessageHandler`/WebView2 message transport for native directory dialogs,
external HTTP(S) links and notifications; responses match pending calls by ID.
Foreign origins and Hub child frames do not get the native facade. Native drop
objects are resolved by Wails 3 before dispatching the existing Tako drop event.
The window/tray remains independent of the daemon's PTY ownership.

Native round-trip smoke harness: start the desktop with `--desktop-smoke`,
`TAKO_DESKTOP_SMOKE_URL` pointing at the loopback desktop-bridge fixture, and
`TAKO_DESKTOP_SMOKE_PROFILE` pointing at a disposable profile. This uses a hidden
window and a separate instance lock, and does not start/stop the daemon or tray.
