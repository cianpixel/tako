//go:build windows

package conpty

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sync"

	"golang.org/x/sys/windows"
)

// Microsoft's redistributable preserves SIXEL sequences that inbox conhost drops.
// Keep the DLL and OpenConsole from the same release; see README.md for provenance.
//
//go:embed runtime.nupkg
var runtimePackage []byte

var runtimeOnce sync.Once
var runtimeErr error

func ensureRuntime() error {
	runtimeOnce.Do(func() { runtimeErr = loadRuntime() })
	return runtimeErr
}

func loadRuntime() error {
	arch := map[string]string{"amd64": "x64", "arm64": "arm64", "386": "x86"}[runtime.GOARCH]
	if arch == "" {
		return fmt.Errorf("unsupported ConPTY architecture %s", runtime.GOARCH)
	}
	cacheDir, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	dir := filepath.Join(cacheDir, "Tako", "conpty", "1.25.261109001", arch)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	archive, err := zip.NewReader(bytes.NewReader(runtimePackage), int64(len(runtimePackage)))
	if err != nil {
		return err
	}
	files := map[string]string{
		"runtimes/win-" + arch + "/native/conpty.dll":        "conpty.dll",
		"build/native/runtimes/" + arch + "/OpenConsole.exe": "OpenConsole.exe",
	}
	for source, name := range files {
		file, err := archive.Open(source)
		if err != nil {
			return err
		}
		data, err := io.ReadAll(file)
		_ = file.Close()
		if err != nil {
			return err
		}
		path := filepath.Join(dir, name)
		if existing, err := os.ReadFile(path); err == nil && bytes.Equal(existing, data) {
			continue
		}
		// Atomic replacement permits separate Tako processes to initialize together.
		temp, err := os.CreateTemp(dir, name+"-*")
		if err != nil {
			return err
		}
		tempName := temp.Name()
		_, writeErr := temp.Write(data)
		closeErr := temp.Close()
		if writeErr != nil || closeErr != nil {
			_ = os.Remove(tempName)
			return fmt.Errorf("extract %s: write=%v close=%v", name, writeErr, closeErr)
		}
		if err := os.Rename(tempName, path); err != nil {
			_ = os.Remove(tempName)
			// Another process may already have extracted and loaded this file.
			existing, readErr := os.ReadFile(path)
			if readErr != nil || !bytes.Equal(existing, data) {
				return err
			}
		}
	}
	dll := windows.NewLazyDLL(filepath.Join(dir, "conpty.dll"))
	if err := dll.Load(); err != nil {
		return fmt.Errorf("load bundled ConPTY: %w", err)
	}
	fCreatePseudoConsole = dll.NewProc("ConptyCreatePseudoConsole")
	fResizePseudoConsole = dll.NewProc("ConptyResizePseudoConsole")
	fClosePseudoConsole = dll.NewProc("ConptyClosePseudoConsole")
	return nil
}
