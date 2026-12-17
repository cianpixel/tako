//go:build windows

package accounts

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"golang.org/x/sys/windows"
)

var codexThreadLockName = regexp.MustCompile(`(?i)^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})\.lock$`)

func lockCodexFile(f *os.File) error {
	return windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
}

func unlockCodexFile(f *os.File) {
	_ = windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &windows.Overlapped{})
}

// Windows refuses to rename the source folder while a writer holds a file in it.
func shareCodexWriterLocks(source, target string) error {
	if err := os.MkdirAll(target, 0700); err != nil {
		return err
	}
	if isReparsePoint(target) {
		return fmt.Errorf("writer lock destination is a link")
	}
	if info, err := os.Lstat(source); err == nil && isReparsePoint(source) {
		if sameHistoryDirectory(source, target) {
			return nil
		}
		return fmt.Errorf("writer lock link points elsewhere")
	} else if err != nil && !os.IsNotExist(err) {
		return err
	} else if err == nil && !info.IsDir() {
		return fmt.Errorf("writer lock source is not a directory")
	}
	if err := os.MkdirAll(source, 0700); err != nil {
		return err
	}
	if _, err := os.Lstat(source + historyMergeSuffix); err == nil {
		return fmt.Errorf("pending writer lock folder exists")
	} else if !os.IsNotExist(err) {
		return err
	}
	files := []*os.File{}
	defer func() {
		for _, f := range files {
			if f != nil {
				unlockCodexFile(f)
				_ = f.Close()
			}
		}
	}()
	for _, dir := range []string{source, target} {
		path := filepath.Join(dir, ".coordination.lock")
		if isReparsePoint(path) {
			return fmt.Errorf("writer coordination is a link")
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return err
		}
		if err = lockCodexFile(f); err != nil {
			_ = f.Close()
			return fmt.Errorf("writer coordination is busy: %w", err)
		}
		files = append(files, f)
	}
	entries, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Name() == ".coordination.lock" {
			continue
		}
		if !codexThreadLockName.MatchString(entry.Name()) {
			return fmt.Errorf("unrecognized writer lock entry %s", entry.Name())
		}
		path := filepath.Join(source, entry.Name())
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || isReparsePoint(path) {
			return fmt.Errorf("untrusted writer lock %s", path)
		}
		f, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			return err
		}
		if err = lockCodexFile(f); err != nil {
			_ = f.Close()
			return fmt.Errorf("Codex writer is active: %w", err)
		}
		unlockCodexFile(f)
		_ = f.Close()
		if err = os.Remove(path); err != nil {
			return err
		}
	}
	unlockCodexFile(files[0])
	_ = files[0].Close()
	files[0] = nil
	pending := source + historyMergeSuffix
	if err = os.Rename(source, pending); err != nil {
		return fmt.Errorf("writer lock folder became busy: %w", err)
	}
	if err = os.Remove(filepath.Join(pending, ".coordination.lock")); err != nil {
		_ = os.Rename(pending, source)
		return err
	}
	if err = os.Remove(pending); err != nil {
		_ = os.Rename(pending, source)
		return err
	}
	if err = createDirJunctionOrSymlink(source, target); err != nil {
		_ = os.Mkdir(source, 0700)
		return err
	}
	return nil
}
