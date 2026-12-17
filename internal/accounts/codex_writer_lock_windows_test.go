//go:build windows

package accounts

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCodexWriterLockDefersHeldAndSweepsStale(t *testing.T) {
	root := t.TempDir()
	source, target := filepath.Join(root, "source"), filepath.Join(root, "target")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(source, "12345678-1234-1234-1234-123456789abc.lock")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err = lockCodexFile(f); err != nil {
		t.Fatal(err)
	}
	if err = shareCodexWriterLocks(source, target); err == nil {
		t.Fatal("moved a held writer lock")
	}
	unlockCodexFile(f)
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	if err = shareCodexWriterLocks(source, target); err != nil {
		t.Fatal(err)
	}
	if !sameHistoryDirectory(source, target) {
		t.Fatal("stale lock prevented sharing")
	}
}

func TestCodexWriterLockRespectsCoordination(t *testing.T) {
	root := t.TempDir()
	source, target := filepath.Join(root, "source"), filepath.Join(root, "target")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(filepath.Join(source, ".coordination.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err = lockCodexFile(f); err != nil {
		t.Fatal(err)
	}
	defer unlockCodexFile(f)
	if err = shareCodexWriterLocks(source, target); err == nil {
		t.Fatal("moved a coordinated folder")
	}
	if isReparsePoint(source) {
		t.Fatal("published a link while coordination was held")
	}
}
