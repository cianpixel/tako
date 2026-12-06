# ConPTY runtime

The standard Windows build and dev scripts bundle Microsoft's pinned ConPTY
runtime by default so terminal image previews survive the PTY transport.

The default commands include the runtime:

```powershell
pnpm dev
pnpm build:win
# Or include the CLI/installer as well:
powershell -File scripts/build-all.ps1 -IncludeCLI -Installer
```

For direct Go builds, add `-tags bundled_conpty`. For desktop builds combine it
with the existing desktop/production tags; Wails accepts `-tags bundled_conpty`.
The explicit `pnpm build:bundled-conpty` and `pnpm dev:bundled-conpty` aliases
remain available. To opt out, use `pnpm build:system-conpty`,
`pnpm dev:system-conpty`, or pass `-SystemConPTY` to the build/dev scripts.
`-BundleConPTY:$false` is also supported. Untagged direct Go builds use the
system runtime and do not embed, extract, or load the redistributable.
Test both variants with `go test ./...` and `go test -tags bundled_conpty ./...`.

Default system-runtime behavior and image/VT support depend on the Windows
version installed on the user's machine. The pinned bundled runtime has been
verified for SIXEL and Kitty graphics. Graphics-passthrough tests are enabled
for builds with `bundled_conpty`.

The terminal uses `github.com/aymanbagabas/go-pty` v0.2.3 with a small local
patch in `third_party/go-pty` that accepts a ConPTY DLL path. This package only
extracts Microsoft's redistributable and releases its console reference after
spawning, letting readers drain output to EOF. Inbox conhost drops graphics
sequences on Windows versions where it has not received graphics support.

`assets/conpty-1.25.261109001.nupkg` is the unmodified Microsoft.Windows.Console.ConPTY
**1.25.261109001** package from:

https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/1.25.261109001/microsoft.windows.console.conpty.1.25.261109001.nupkg

SHA-256: `3d77f535df848e44225c2a8912ac844fecb23f3057732b639f3034b587496f09`

Microsoft's MIT license is reproduced in LICENSE.microsoft. The package contains
the paired conpty.dll/OpenConsole.exe for
x64, ARM64 and x86. In bundled builds these are embedded in Tako, then extracted to the user's
local cache under `Tako/conpty/<version>/<architecture>`. No runtime download or
Windows Terminal installation is needed. Existing files are compared to the
embedded bytes before loading; extraction uses atomic replacement.

Create/resize/close and console-reference release use the bundled DLL. Process creation and attribute-list
APIs still come from kernel32. No undocumented pseudoconsole flags are used.
Version, source URL, archive hash, payload hashes and license provenance are
recorded in `manifest.json`. Bundled builds validate archive and payload hashes
before extracting. Run `go run ./tools/deps verify` to check all pins.
Use `go run ./tools/deps runtime-update --version <version> --sha256 <hash>`
for validated updates. See `docs/dependencies.md` for maintenance and packaging.
