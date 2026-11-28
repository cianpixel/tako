//go:build windows

package accounts

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// resolveWindowsHookExePath converts a path containing spaces (e.g. C:\Program Files\Tako\tako.exe)
// into its Windows 8.3 short path (e.g. C:\PROGRA~1\Tako\tako.exe) so hook commands work without
// quoting issues across PowerShell (Codex), cmd.exe (Antigravity), and POSIX shells.
func resolveWindowsHookExePath(exePath string) string {
	clean := filepath.Clean(exePath)
	if !strings.Contains(clean, " ") {
		return clean
	}
	inPtr, err := windows.UTF16PtrFromString(clean)
	if err != nil {
		return clean
	}
	n, err := windows.GetShortPathName(inPtr, nil, 0)
	if err != nil || n == 0 {
		return clean
	}
	buf := make([]uint16, n)
	n2, err := windows.GetShortPathName(inPtr, &buf[0], n)
	if err != nil || n2 == 0 {
		return clean
	}
	short := windows.UTF16ToString(buf[:n2])
	if short != "" && !strings.Contains(short, " ") {
		return short
	}
	return clean
}
