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
Default binaries embed neither the archive nor the runtime manifest.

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

`scripts/build-all.ps1` verifies pins before building. With `-Installer` (also
used by `pnpm build:win`), it creates `dist/Tako-<version>-<arch>-setup.exe`.
The installer includes `THIRD_PARTY_NOTICES.txt`, JSON inventory and license
texts under `notices/`. The build does not create a portable ZIP.
The build log reports the selected runtime mode. Both modes use the same
installer filename; a later build replaces the previous file.

The collector inventories runtime Go packages, the Go runtime, shipped fonts and pnpm production
dependencies. Windows desktop dependencies are included with `--desktop`.
Bundled releases also include Microsoft's license and manifest. Missing license
texts fail packaging. `go-localereader v0.0.1` omits its license file; its
supplement in `third_party/licenses` records an immutable source and checksum.

```powershell
go run ./tools/deps notices --output dist/fresh-notices --desktop --bundled
```

Output must be new or empty. Omit `--bundled` for system builds and `--desktop`
for CLI-only builds. Direct `go build` does not package notices; distribute the
whole generated directory alongside the executable. For direct `wails build
-nsis`, first copy generated notices into `apps/desktop/build/windows/installer/notices`.

GitHub Actions verifies dependency pins, tests the frontend and Go packages,
and builds Windows releases for both `system` and `bundled` ConPTY modes in a
single `windows-latest` job. Each artifact bundles the Wails desktop binary
(with Windows icon, metadata, and DPI manifest), NSIS installer
(`Tako-<version>-<arch>-<mode>-setup.exe`), headless CLI (`tako-cli.exe`), and
generated third-party notices. CI needs a push or PR to run.
