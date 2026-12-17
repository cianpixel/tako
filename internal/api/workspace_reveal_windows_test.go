//go:build windows

package api

import (
	"os"
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestWorkspaceRevealParsesAbsoluteShellItems(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "thư mục, có khoảng trắng")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "tệp, kiểm tra.txt")
	if err := os.WriteFile(file, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	called := false
	err := withWorkspaceRevealItems(file, func(folder, item uintptr) error {
		called = true
		for pidl, expected := range map[uintptr]string{folder: dir, item: file} {
			buffer := make([]uint16, 32768)
			ok, _, _ := explorerShellDLL.NewProc("SHGetPathFromIDListEx").Call(pidl, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)), 0)
			if ok == 0 {
				t.Fatal("Shell item is not an absolute filesystem PIDL")
			}
			actual := windows.UTF16ToString(buffer)
			actualInfo, actualErr := os.Stat(actual)
			expectedInfo, expectedErr := os.Stat(expected)
			if actualErr != nil || expectedErr != nil || !os.SameFile(actualInfo, expectedInfo) {
				t.Fatalf("Shell item = %q; want %q (stat errors: %v, %v)", actual, expected, actualErr, expectedErr)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("selection callback not reached")
	}
	if err := withWorkspaceRevealItems(filepath.Join(dir, "missing.txt"), func(uintptr, uintptr) error { t.Fatal("missing item reached Shell selection"); return nil }); err == nil {
		t.Fatal("missing file was accepted")
	}
}
