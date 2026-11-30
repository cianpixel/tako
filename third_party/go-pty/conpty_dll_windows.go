//go:build windows

package pty

import (
	"fmt"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

// NewWithConPTYDLL uses a caller-supplied Microsoft ConPTY redistributable.
// The DLL must be an absolute path, with its matching OpenConsole.exe adjacent.
// New retains upstream's default system ConPTY behavior.
func NewWithConPTYDLL(dllPath string) (Pty, error) {
	if dllPath == "" || !filepath.IsAbs(dllPath) {
		return nil, fmt.Errorf("ConPTY DLL path must be absolute")
	}
	return newPtyWithDLL(dllPath)
}

type conPTYAPI struct {
	create func(windows.Coord, windows.Handle, windows.Handle, uint32, *windows.Handle) error
	resize func(windows.Handle, windows.Coord) error
	close  func(windows.Handle)
}

func loadConPTYAPI(path string) (conPTYAPI, error) {
	if path == "" {
		return conPTYAPI{windows.CreatePseudoConsole, windows.ResizePseudoConsole, windows.ClosePseudoConsole}, nil
	}
	dll := windows.NewLazyDLL(path)
	create := dll.NewProc("ConptyCreatePseudoConsole")
	resize := dll.NewProc("ConptyResizePseudoConsole")
	closeConsole := dll.NewProc("ConptyClosePseudoConsole")
	for _, proc := range []*windows.LazyProc{create, resize, closeConsole} {
		if err := proc.Find(); err != nil {
			return conPTYAPI{}, fmt.Errorf("load bundled ConPTY: %w", err)
		}
	}
	pack := func(size windows.Coord) uintptr {
		return uintptr(uint16(size.X)) | uintptr(uint16(size.Y))<<16
	}
	return conPTYAPI{
		create: func(size windows.Coord, in, out windows.Handle, flags uint32, handle *windows.Handle) error {
			result, _, _ := create.Call(pack(size), uintptr(in), uintptr(out), uintptr(flags), uintptr(unsafe.Pointer(handle)))
			if result != 0 {
				return fmt.Errorf("ConptyCreatePseudoConsole: HRESULT 0x%x", result)
			}
			return nil
		},
		resize: func(handle windows.Handle, size windows.Coord) error {
			result, _, _ := resize.Call(uintptr(handle), pack(size))
			if result != 0 {
				return fmt.Errorf("ConptyResizePseudoConsole: HRESULT 0x%x", result)
			}
			return nil
		},
		close: func(handle windows.Handle) { _, _, _ = closeConsole.Call(uintptr(handle)) },
	}, nil
}
