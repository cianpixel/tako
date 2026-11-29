# ConPTY runtime

The Go wrapper is derived from `github.com/UserExistsError/conpty` v0.1.4
(MIT; see LICENSE). Its console API calls load Microsoft's redistributable
instead of kernel32's inbox implementation. The latter drops SIXEL output on
Windows versions where the console host has not received graphics support.

`runtime.nupkg` is the unmodified Microsoft.Windows.Console.ConPTY
**1.25.261109001** package from:

https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/1.25.261109001/microsoft.windows.console.conpty.1.25.261109001.nupkg

SHA-256: `3d77f535df848e44225c2a8912ac844fecb23f3057732b639f3034b587496f09`

Microsoft's MIT license is reproduced in LICENSE.microsoft. The package contains
the paired conpty.dll/OpenConsole.exe for
x64, ARM64 and x86. These are embedded in Tako, then extracted to the user's
local cache under `Tako/conpty/<version>/<architecture>`. No runtime download or
Windows Terminal installation is needed. Existing files are compared to the
embedded bytes before loading; extraction uses atomic replacement.

Only create/resize/close use the bundled DLL. Process creation and attribute-list
APIs still come from kernel32. No undocumented pseudoconsole flags are used.
When updating, download the pinned NuGet package, record its checksum here, and
update the extraction version in runtime_windows.go. Run the terminal package
tests on Windows to verify graphics pass through the actual ConPTY transport.
