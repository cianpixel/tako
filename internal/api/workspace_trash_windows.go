//go:build windows

package api

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var explorerShellDLL = windows.NewLazySystemDLL("shell32.dll")
var explorerOleDLL = windows.NewLazySystemDLL("ole32.dll")

func shellResult(value uintptr) error {
	if int32(value) < 0 {
		return fmt.Errorf("Windows Shell operation failed (0x%08x)", uint32(value))
	}
	return nil
}

type shellObject struct{ vtable *[23]uintptr }

func shellMethod(object *shellObject, method int, args ...uintptr) error {
	function := object.vtable[method]
	arguments := append([]uintptr{uintptr(unsafe.Pointer(object))}, args...)
	result, _, _ := syscall.SyscallN(function, arguments...)
	return shellResult(result)
}

func recycleWorkspaceEntry(root *os.Root, name string) error {
	if err := checkWorkspaceMutationLinks(root, name); err != nil {
		return err
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	result, _, _ := explorerOleDLL.NewProc("CoInitializeEx").Call(0, 2)
	if err := shellResult(result); err != nil {
		return err
	}
	defer explorerOleDLL.NewProc("CoUninitialize").Call()
	class, _ := windows.GUIDFromString("{3AD05575-8857-4850-9277-11B85BDB8E09}")
	iface, _ := windows.GUIDFromString("{947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8}")
	var operation *shellObject
	result, _, _ = explorerOleDLL.NewProc("CoCreateInstance").Call(uintptr(unsafe.Pointer(&class)), 0, 1, uintptr(unsafe.Pointer(&iface)), uintptr(unsafe.Pointer(&operation)))
	if err := shellResult(result); err != nil {
		return err
	}
	defer shellMethod(operation, 2)
	// RECYCLEONDELETE and EARLYFAILURE prohibit a silent permanent-delete fallback.
	// https://learn.microsoft.com/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperation-setoperationflags
	if err := shellMethod(operation, 5, 0x00080000|0x00100000|0x20000000|0x0400|0x0010|0x0004); err != nil {
		return err
	}
	itemInterface, _ := windows.GUIDFromString("{43826D1E-E718-42EE-BC55-A1E261C37BFE}")
	absolute, err := windows.UTF16PtrFromString(filepath.Join(root.Name(), name))
	if err != nil {
		return err
	}
	var item *shellObject
	result, _, _ = explorerShellDLL.NewProc("SHCreateItemFromParsingName").Call(uintptr(unsafe.Pointer(absolute)), 0, uintptr(unsafe.Pointer(&itemInterface)), uintptr(unsafe.Pointer(&item)))
	if err := shellResult(result); err != nil {
		return err
	}
	defer shellMethod(item, 2)
	if err := shellMethod(operation, 18, uintptr(unsafe.Pointer(item)), 0); err != nil {
		return err
	}
	if err := shellMethod(operation, 21); err != nil {
		return err
	}
	var aborted int32
	if err := shellMethod(operation, 22, uintptr(unsafe.Pointer(&aborted))); err != nil {
		return err
	}
	if aborted != 0 {
		return errors.New("moving to the Recycle Bin was cancelled")
	}
	if _, err := root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
		return errors.New("the item could not be moved to the Recycle Bin")
	}
	runtime.KeepAlive(absolute)
	return nil
}
