package accounts

import (
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/cianpixel/tako/internal/config"
)

var sharedCodexDirectories = []string{"thread-writer-locks", "sessions", "archived_sessions", "rollout-migrations"}

const historyMergeSuffix = ".tako-profile-merge"

func sameHistoryDirectory(a, b string) bool {
	x, e1 := os.Stat(a)
	y, e2 := os.Stat(b)
	return e1 == nil && e2 == nil && x.IsDir() && y.IsDir() && os.SameFile(x, y)
}

func sharedCodexHistoryReady(home, store string) bool {
	for _, name := range sharedCodexDirectories {
		if !sameHistoryDirectory(filepath.Join(home, name), filepath.Join(store, name)) {
			return false
		}
	}
	return true
}

func (s *Service) ensureSharedSessionsForHome(home string) error {
	s.sharedHistoryMu.Lock()
	defer s.sharedHistoryMu.Unlock()
	s.mu.RLock()
	sessions := s.sharedCodexSessionsDir
	disabled := s.historySharingDisabled
	s.mu.RUnlock()
	if disabled || sessions == "" || strings.TrimSpace(home) == "" {
		return nil
	}
	store := filepath.Dir(sessions)
	if err := os.MkdirAll(home, 0700); err != nil {
		return err
	}
	if config.CanonicalizePath(home) == config.CanonicalizePath(store) {
		for _, name := range sharedCodexDirectories {
			if err := os.MkdirAll(filepath.Join(store, name), 0700); err != nil {
				return err
			}
		}
		go s.healCodexHistoryIndex(store)
		return nil
	}
	for _, name := range sharedCodexDirectories {
		if name == "thread-writer-locks" {
			if err := shareCodexWriterLocks(filepath.Join(home, name), filepath.Join(store, name)); err != nil {
				return fmt.Errorf("share Codex %s: %w", name, err)
			}
			continue
		}
		if err := shareCodexHistoryDirectoryWithIndex(filepath.Join(home, name), filepath.Join(store, name), name == "thread-writer-locks", (name == "sessions" || name == "archived_sessions"), store); err != nil {
			return fmt.Errorf("share Codex %s: %w", name, err)
		}
	}
	go s.healCodexHistoryIndex(store)
	return nil
}

func shareCodexHistoryDirectory(source, target string, lockFolder bool) error {
	return shareCodexHistoryDirectoryWithIndex(source, target, lockFolder, false, "")
}

func shareCodexHistoryDirectoryWithIndex(source, target string, lockFolder, index bool, store string) error {
	if err := os.MkdirAll(target, 0700); err != nil {
		return err
	}
	if isReparsePoint(target) {
		return fmt.Errorf("shared history destination is a link: %s", target)
	}
	info, err := os.Lstat(source)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if err == nil && isReparsePoint(source) {
		if sameHistoryDirectory(source, target) {
			return nil
		}
		return fmt.Errorf("existing link points elsewhere: %s", source)
	}
	pending := source + historyMergeSuffix
	if err == nil {
		if !info.IsDir() {
			return fmt.Errorf("not a directory: %s", source)
		}
		if lockFolder {
			entries, readErr := os.ReadDir(source)
			if readErr != nil {
				return readErr
			}
			if len(entries) > 0 {
				return fmt.Errorf("writer locks exist; sharing deferred")
			}
		}
		if _, pendingErr := os.Lstat(pending); pendingErr == nil {
			return fmt.Errorf("both source and pending history exist: %s", pending)
		} else if !os.IsNotExist(pendingErr) {
			return pendingErr
		}
		if err = os.Rename(source, pending); err != nil {
			return err
		}
	}
	if info, pendingErr := os.Lstat(pending); pendingErr == nil {
		if !info.IsDir() || isReparsePoint(pending) {
			return fmt.Errorf("untrusted pending history: %s", pending)
		}
		if mergeErr := mergeCodexHistory(pending, target, index, store); mergeErr != nil {
			// Keep the pending directory reachable at its original path if publication fails.
			if _, sourceErr := os.Lstat(source); os.IsNotExist(sourceErr) {
				_ = os.Rename(pending, source)
			}
			return mergeErr
		}
	} else if !os.IsNotExist(pendingErr) {
		return pendingErr
	}
	if err = createDirJunctionOrSymlink(source, target); err != nil {
		if _, pendingErr := os.Lstat(pending); pendingErr == nil {
			_ = os.Rename(pending, source)
		}
		return err
	}
	return nil
}

// Hard links retain a live writer's inode. Existing names and unsupported entries stay in pending.
func mergeCodexHistory(source, target string, index bool, store string) error {
	if err := linkCodexHistory(source, target, index, store); err != nil {
		return err
	}
	if err := pruneLinkedCodexHistory(source, target); err != nil {
		log.Printf("[codex-history] linked history retained for later cleanup: %v", err)
	}
	return nil
}

func linkCodexHistory(source, target string, index bool, store string) error {
	entries, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		from, to := filepath.Join(source, entry.Name()), filepath.Join(target, entry.Name())
		info, err := os.Lstat(from)
		if err != nil {
			return err
		}
		if isReparsePoint(from) {
			return fmt.Errorf("history contains a link: %s", from)
		}
		existing, targetErr := os.Lstat(to)
		if targetErr != nil && !os.IsNotExist(targetErr) {
			return targetErr
		}
		if targetErr == nil && isReparsePoint(to) {
			return fmt.Errorf("shared history contains a link: %s", to)
		}
		if info.IsDir() {
			if targetErr == nil && !existing.IsDir() {
				continue
			}
			if targetErr != nil {
				if err = os.Mkdir(to, 0700); err != nil {
					return err
				}
			}
			if err = linkCodexHistory(from, to, index, store); err != nil {
				return err
			}
		} else if info.Mode().IsRegular() {
			if targetErr == nil {
				continue
			}
			if index {
				if err = markCodexHistoryIndexPending(store, entry.Name()); err != nil {
					return err
				}
			}
			if err = os.Link(from, to); err != nil {
				return fmt.Errorf("retain history; hard link failed: %w", err)
			}
		} else {
			return fmt.Errorf("unsupported history entry: %s", from)
		}
	}
	return nil
}

func pruneLinkedCodexHistory(source, target string) error {
	entries, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		from, to := filepath.Join(source, entry.Name()), filepath.Join(target, entry.Name())
		info, err := os.Lstat(from)
		if err != nil {
			return err
		}
		other, err := os.Lstat(to)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if isReparsePoint(from) || isReparsePoint(to) {
			continue
		}
		if info.IsDir() && other.IsDir() {
			if err = pruneLinkedCodexHistory(from, to); err != nil {
				return err
			}
		} else if info.Mode().IsRegular() && other.Mode().IsRegular() && os.SameFile(info, other) {
			if err = os.Remove(from); err != nil {
				return err
			}
		}
	}
	remaining, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	if len(remaining) == 0 {
		return os.Remove(source)
	}
	log.Printf("[codex-history] conflicting history preserved in %s", source)
	return nil
}
