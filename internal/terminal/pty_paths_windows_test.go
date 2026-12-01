package terminal

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestPTYExitDrainsOutputWithShortWorkingDirectory(t *testing.T) {
	cwd := filepath.Join(t.TempDir(), "working directory")
	if err := os.Mkdir(cwd, 0o700); err != nil {
		t.Fatal(err)
	}
	longPath, err := windows.UTF16FromString(cwd)
	if err != nil {
		t.Fatal(err)
	}
	buffer := make([]uint16, 32768)
	length, err := windows.GetShortPathName(&longPath[0], &buffer[0], uint32(len(buffer)))
	if err != nil || length == 0 || length >= uint32(len(buffer)) {
		t.Fatalf("get short working directory: length=%d, error=%v", length, err)
	}
	shortPath := windows.UTF16ToString(buffer[:length])
	if strings.EqualFold(shortPath, cwd) {
		t.Skip("8.3 path aliases are disabled on this volume")
	}
	t.Logf("PTY working directory uses 8.3 alias: %s", shortPath)
	testPTYExitDrainsOutputAndPreservesContext(t, shortPath)
}
