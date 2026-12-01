//go:build windows

package api

import (
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"os/exec"
	"runtime"
	"time"
	"unicode/utf16"
	"unsafe"
)

var explorerUserDLL = windows.NewLazySystemDLL("user32.dll")
var explorerKernelDLL = windows.NewLazySystemDLL("kernel32.dll")

func withWorkspaceClipboard(fn func() error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	class, _ := windows.UTF16PtrFromString("STATIC")
	window, _, err := explorerUserDLL.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(class)), 0, 0, 0, 0, 0, 0, ^uintptr(2), 0, 0, 0)
	if window == 0 {
		return fmt.Errorf("create clipboard owner: %w", err)
	}
	defer explorerUserDLL.NewProc("DestroyWindow").Call(window)
	for attempt := 0; attempt < 10; attempt++ {
		ok, _, _ := explorerUserDLL.NewProc("OpenClipboard").Call(window)
		if ok != 0 {
			defer explorerUserDLL.NewProc("CloseClipboard").Call()
			return fn()
		}
		time.Sleep(15 * time.Millisecond)
	}
	return errors.New("the system clipboard is busy; try again")
}

func setClipboardBytes(format uintptr, data []byte) error {
	handle, _, err := explorerKernelDLL.NewProc("GlobalAlloc").Call(0x0002, uintptr(len(data)))
	if handle == 0 {
		return err
	}
	owned := true
	defer func() {
		if owned {
			explorerKernelDLL.NewProc("GlobalFree").Call(handle)
		}
	}()
	buffer, _, err := explorerKernelDLL.NewProc("GlobalLock").Call(handle)
	if buffer == 0 {
		return err
	}
	explorerKernelDLL.NewProc("RtlMoveMemory").Call(buffer, uintptr(unsafe.Pointer(&data[0])), uintptr(len(data)))
	explorerKernelDLL.NewProc("GlobalUnlock").Call(handle)
	result, _, err := explorerUserDLL.NewProc("SetClipboardData").Call(format, handle)
	if result == 0 {
		return err
	}
	owned = false
	runtime.KeepAlive(data)
	return nil
}

func dropEffectFormat() uintptr {
	name, _ := windows.UTF16PtrFromString("Preferred DropEffect")
	value, _, _ := explorerUserDLL.NewProc("RegisterClipboardFormatW").Call(uintptr(unsafe.Pointer(name)))
	return value
}

func writeWorkspaceClipboard(paths []string, cut bool) error {
	return withWorkspaceClipboard(func() error {
		if len(paths) == 0 {
			return errors.New("no files selected")
		}
		wide := make([]uint16, 0)
		for _, path := range paths {
			wide = append(wide, utf16.Encode([]rune(path))...)
			wide = append(wide, 0)
		}
		wide = append(wide, 0)
		data := make([]byte, 20+len(wide)*2)
		data[0] = 20
		data[16] = 1 // DROPFILES.pFiles and fWide
		for index, value := range wide {
			data[20+index*2] = byte(value)
			data[21+index*2] = byte(value >> 8)
		}
		if ok, _, err := explorerUserDLL.NewProc("EmptyClipboard").Call(); ok == 0 {
			return err
		}
		if err := setClipboardBytes(15, data); err != nil {
			return err
		}
		effect := byte(1)
		if cut {
			effect = 2
		}
		return setClipboardBytes(dropEffectFormat(), []byte{effect, 0, 0, 0})
	})
}

func readWorkspaceClipboard() (paths []string, cut bool, err error) {
	err = withWorkspaceClipboard(func() error {
		handle, _, _ := explorerUserDLL.NewProc("GetClipboardData").Call(15)
		if handle == 0 {
			return errors.New("no files on the clipboard")
		}
		count, _, _ := explorerShellDLL.NewProc("DragQueryFileW").Call(handle, 0xffffffff, 0, 0)
		if count > 1000 {
			return errors.New("select at most 1000 clipboard entries")
		}
		for index := uintptr(0); index < count; index++ {
			length, _, _ := explorerShellDLL.NewProc("DragQueryFileW").Call(handle, index, 0, 0)
			if length > 32767 {
				return errors.New("clipboard path is too long")
			}
			buffer := make([]uint16, length+1)
			explorerShellDLL.NewProc("DragQueryFileW").Call(handle, index, uintptr(unsafe.Pointer(&buffer[0])), length+1)
			paths = append(paths, windows.UTF16ToString(buffer))
		}
		effect, _, _ := explorerUserDLL.NewProc("GetClipboardData").Call(dropEffectFormat())
		if effect != 0 {
			buffer, _, _ := explorerKernelDLL.NewProc("GlobalLock").Call(effect)
			if buffer != 0 {
				var value uint32
				explorerKernelDLL.NewProc("RtlMoveMemory").Call(uintptr(unsafe.Pointer(&value)), buffer, 4)
				explorerKernelDLL.NewProc("GlobalUnlock").Call(effect)
				cut = value&2 != 0
			}
		}
		return nil
	})
	return
}

func openWorkspaceExternal(path string, choose bool) error {
	if choose {
		cmd := exec.Command("rundll32.exe", "shell32.dll,OpenAs_RunDLL", path)
		if err := cmd.Start(); err != nil {
			return err
		}
		go cmd.Wait()
		return nil
	}
	verb, _ := windows.UTF16PtrFromString("open")
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	result, _, _ := explorerShellDLL.NewProc("ShellExecuteW").Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(file)), 0, 0, 1)
	if result <= 32 {
		return fmt.Errorf("cannot open application (Windows Shell error %d)", result)
	}
	return nil
}
