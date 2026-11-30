# Tako's go-pty integration

Upstream: https://github.com/aymanbagabas/go-pty, tag **v0.2.3**
(commit `b1081175e7d78aa5e2fd02f88bcbc0af4e280039`), MIT license in LICENSE.
The root Go source, go.mod, go.sum and README are copied from that release.
The root and desktop modules use a local replace directive so both builds use
the same pinned implementation.

Local changes:

- `conpty_dll_windows.go`: add `NewWithConPTYDLL(absolutePath)` and per-instance
  create/resize/close functions for Microsoft's redistributable. Ordinary `New`
  retains upstream's system-runtime behavior. No global API hooks are replaced.
- `pty_windows.go`: route through those functions; close pipe handles when
  construction fails; make Close idempotent and reject resize after Close;
  add CloseConsole to shut down the host without discarding unread output.
- `cmd_windows.go`: close CreateProcess's original process handle after
  `os.FindProcess` acquires the handle owned by `os.Process`; delete the thread
  attribute list if process startup fails.

Default Tako builds use the Windows system runtime. The `bundled_conpty` build
tag opts into embedding Microsoft's redistributable in `internal/conptyruntime`.
Bundled mode releases its console reference after spawning. System mode calls
CloseConsole after the shell exits, keeping the pipe open to drain output to
EOF. Windows process trees remain managed by Tako's Job Object, and Unix process
groups are managed by the platform adapter.

`tako.patch` records the source changes against v0.2.3. To update, compare a new
upstream tag, reapply/review that patch, and run Tako's terminal tests, including
graphics passthrough, exit/output draining, repeated Close and process cleanup.
The runtime DLL and OpenConsole must always come from the same Microsoft package.

`upstream.json` pins the module archive hash, commit and source file inventory.
Run `go run ./tools/deps verify` from the repository root to download
that version, apply `tako.patch` in isolation and compare it to this fork.
See `docs/dependencies.md` for updates, CI and distribution notices.
