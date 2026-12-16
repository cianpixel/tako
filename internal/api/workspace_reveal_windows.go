//go:build windows

package api

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

func revealWorkspaceEntry(target string) error {
	return withWorkspaceRevealItems(target, func(folder, item uintptr) error {
		// Match Electron's ShowItemInFolder: one absolute file PIDL, not ILFindLastID.
		result, _, _ := explorerShellDLL.NewProc("SHOpenFolderAndSelectItems").Call(folder, 1, uintptr(unsafe.Pointer(&item)), 0)
		runtime.KeepAlive(item)
		return shellResult(result)
	})
}

func withWorkspaceRevealItems(target string, selectItem func(folder, item uintptr) error) error {
	if _, err := os.Stat(target); err != nil {
		return err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	result, _, _ := explorerOleDLL.NewProc("CoInitializeEx").Call(0, 2)
	if err := shellResult(result); err != nil {
		return err
	}
	defer explorerOleDLL.NewProc("CoUninitialize").Call()
	var desktop *shellObject
	result, _, _ = explorerShellDLL.NewProc("SHGetDesktopFolder").Call(uintptr(unsafe.Pointer(&desktop)))
	if err := shellResult(result); err != nil {
		return err
	}
	defer shellMethod(desktop, 2)

	parse := func(path string) (uintptr, error) {
		wide, err := windows.UTF16PtrFromString(path)
		if err != nil {
			return 0, err
		}
		var pidl uintptr
		err = shellMethod(desktop, 3, 0, 0, uintptr(unsafe.Pointer(wide)), 0, uintptr(unsafe.Pointer(&pidl)), 0)
		runtime.KeepAlive(wide)
		return pidl, err
	}
	target = filepath.Clean(target)
	folder, err := parse(strings.TrimRight(filepath.Dir(target), `\`) + `\`)
	if err != nil {
		return err
	}
	defer explorerOleDLL.NewProc("CoTaskMemFree").Call(folder)
	item, err := parse(target)
	if err != nil {
		return err
	}
	defer explorerOleDLL.NewProc("CoTaskMemFree").Call(item)
	return selectItem(folder, item)
}
