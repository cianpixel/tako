package accounts

import (
	"fmt"
	"os"
	"path/filepath"
)

func withCodexIdleWriterLocks(dir string, operation func() error) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if isReparsePoint(dir) {
		return fmt.Errorf("untrusted Codex writer lock directory")
	}
	coord := filepath.Join(dir, ".coordination.lock")
	if isReparsePoint(coord) {
		return fmt.Errorf("untrusted Codex coordination lock")
	}
	f, err := os.OpenFile(coord, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = lockCodexFile(f); err != nil {
		return fmt.Errorf("Codex writer coordination is busy: %w", err)
	}
	defer unlockCodexFile(f)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() == ".coordination.lock" {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		if !codexThreadLockName.MatchString(entry.Name()) || isReparsePoint(path) {
			return fmt.Errorf("unrecognized Codex writer lock: %s", entry.Name())
		}
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("untrusted Codex writer lock: %s", entry.Name())
		}
		thread, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			return err
		}
		if err = lockCodexFile(thread); err != nil {
			_ = thread.Close()
			return fmt.Errorf("Codex writer is active: %w", err)
		}
		unlockCodexFile(thread)
		_ = thread.Close()
	}
	return operation()
}
