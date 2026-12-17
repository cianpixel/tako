package accounts

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/google/uuid"
)

func (s *Service) CodexHistorySharingEnabled() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return !s.historySharingDisabled
}

// The persisted preference precedes filesystem work so an interrupted change can be retried.
func (s *Service) SetCodexHistorySharing(enabled bool) error {
	if !s.historyIndexMu.TryLock() {
		return fmt.Errorf("Codex history indexing is in progress; try again when it finishes")
	}
	defer func() {
		s.historyIndexMu.Unlock()
		if s.CodexHistorySharingEnabled() {
			s.mu.RLock()
			dir := s.sharedCodexSqliteDir
			s.mu.RUnlock()
			if dir != "" {
				go s.healCodexHistoryIndex(dir)
			}
		}
	}()
	if s.db == nil {
		return fmt.Errorf("account database unavailable")
	}
	value := "false"
	if enabled {
		value = "true"
	}
	_, err := s.db.Exec(`INSERT INTO settings(key,value_json,updated_at) VALUES('codex_share_history',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`, value, time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.historySharingDisabled = !enabled
	s.mu.Unlock()
	if enabled {
		return s.EnsureAllCodexSharedSessions()
	}
	if err := s.unshareAllCodexHistory(); err != nil {
		if _, rollbackErr := s.db.Exec(`UPDATE settings SET value_json='true' WHERE key='codex_share_history'`); rollbackErr == nil {
			s.mu.Lock()
			s.historySharingDisabled = false
			s.mu.Unlock()
			if restoreErr := s.EnsureAllCodexSharedSessions(); restoreErr != nil {
				return fmt.Errorf("disable sharing: %v; restore sharing: %w", err, restoreErr)
			}
		}
		return err
	}
	return nil
}

func (s *Service) unshareAllCodexHistory() error {
	s.sharedHistoryMu.Lock()
	defer s.sharedHistoryMu.Unlock()
	s.mu.RLock()
	sessions := s.sharedCodexSessionsDir
	s.mu.RUnlock()
	if sessions == "" {
		return nil
	}
	store := filepath.Dir(sessions)
	accounts, err := s.List("codex")
	if err != nil {
		return err
	}
	return withCodexIdleWriterLocks(filepath.Join(store, "thread-writer-locks"), func() error {
		var first error
		for _, account := range accounts {
			if account.HomePath == "" || config.CanonicalizePath(account.HomePath) == config.CanonicalizePath(store) {
				continue
			}
			if err := unshareCodexHistory(account.HomePath, store, account.SourceType == "managed"); err != nil && first == nil {
				first = err
			}
		}
		return first
	})
}

func unshareCodexHistory(home, store string, moveDatabases bool) error {
	marker := filepath.Join(home, ".tako-unshare-pending")
	linked := false
	for _, name := range sharedCodexDirectories {
		if name != "thread-writer-locks" && isReparsePoint(filepath.Join(home, name)) && sameHistoryDirectory(filepath.Join(home, name), filepath.Join(store, name)) {
			linked = true
		}
	}
	_, markerErr := os.Lstat(marker)
	if !linked && os.IsNotExist(markerErr) {
		return nil
	}
	_, settings, configErr := readCodexConfig(filepath.Join(home, "config.toml"))
	if configErr != nil {
		return fmt.Errorf("read Codex config before unsharing: %w", configErr)
	}
	if value, ok := settings["sqlite_home"].(string); ok && value != "" && config.CanonicalizePath(value) == config.CanonicalizePath(store) {
		return fmt.Errorf("Codex config pins the shared sqlite_home; remove it before disabling sharing")
	}
	if markerErr != nil && !os.IsNotExist(markerErr) {
		return markerErr
	}
	if markerErr == nil && isReparsePoint(marker) {
		return fmt.Errorf("untrusted unshare marker")
	}
	if markerErr != nil {
		if err := os.WriteFile(marker, nil, 0600); err != nil {
			return err
		}
	}
	for _, name := range sharedCodexDirectories {
		if name == "thread-writer-locks" {
			continue
		}
		path := filepath.Join(home, name)
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			if err = os.Mkdir(path, 0700); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		if !isReparsePoint(path) {
			if !info.IsDir() {
				return fmt.Errorf("history path is not a directory: %s", path)
			}
			continue
		}
		if !sameHistoryDirectory(path, filepath.Join(store, name)) {
			return fmt.Errorf("history link points elsewhere: %s", path)
		}
		if err = os.Remove(path); err != nil {
			return err
		}
		if err = os.Mkdir(path, 0700); err != nil {
			_ = createDirJunctionOrSymlink(path, filepath.Join(store, name))
			return err
		}
	}
	if !moveDatabases {
		return os.Remove(marker)
	}
	entries, err := os.ReadDir(home)
	if err != nil {
		return err
	}
	holdingRoot := filepath.Join(home, ".tako-pre-share-db")
	if info, err := os.Lstat(holdingRoot); err == nil && (!info.IsDir() || isReparsePoint(holdingRoot)) {
		return fmt.Errorf("untrusted Codex database holding directory")
	} else if err != nil && !os.IsNotExist(err) {
		return err
	}
	holding := filepath.Join(holdingRoot, uuid.NewString())
	for _, entry := range entries {
		name := strings.ToLower(entry.Name())
		if !strings.HasSuffix(name, ".sqlite") && !strings.HasSuffix(name, ".sqlite-wal") && !strings.HasSuffix(name, ".sqlite-shm") {
			continue
		}
		path := filepath.Join(home, entry.Name())
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || isReparsePoint(path) {
			return fmt.Errorf("untrusted Codex database: %s", path)
		}
		if err = os.MkdirAll(holding, 0700); err != nil {
			return err
		}
		if err = os.Rename(path, filepath.Join(holding, entry.Name())); err != nil {
			return err
		}
	}
	return os.Remove(marker)
}
