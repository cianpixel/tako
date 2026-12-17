package accounts

import (
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/providers"
)

// EnableSharedCodexSessions configures a single shared Codex sessions directory (e.g. ~/.codex/sessions)
// and shared CODEX_SQLITE_HOME (its parent ~/.codex), linking every registered Codex account's
// CODEX_HOME/sessions via an NTFS Directory Junction (on Windows) or symlink (on Unix).
func (s *Service) EnableSharedCodexSessions(sharedDir string) error {
	clean := config.CleanDisplayPath(sharedDir)
	if clean == "" {
		return nil
	}
	if err := os.MkdirAll(clean, 0o700); err != nil {
		return fmt.Errorf("create shared codex sessions dir: %w", err)
	}
	sqliteDir := config.CleanDisplayPath(filepath.Dir(clean))
	if sqliteDir != "" {
		_ = os.MkdirAll(sqliteDir, 0o700)
	}
	s.mu.Lock()
	s.sharedCodexSessionsDir = clean
	s.sharedCodexSqliteDir = sqliteDir
	s.mu.Unlock()
	var saved string
	if s.db != nil && s.db.QueryRow(`SELECT value_json FROM settings WHERE key='codex_share_history'`).Scan(&saved) == nil {
		var enabled bool
		if json.Unmarshal([]byte(saved), &enabled) == nil && !enabled {
			s.mu.Lock()
			s.historySharingDisabled = true
			s.mu.Unlock()
			if err := s.unshareAllCodexHistory(); err != nil {
				if rollbackErr := s.SetCodexHistorySharing(true); rollbackErr != nil {
					return fmt.Errorf("unshare history: %v; restore sharing: %w", err, rollbackErr)
				}
				return fmt.Errorf("unshare history: %w", err)
			}
			return nil
		}
	}
	return s.EnsureAllCodexSharedSessions()
}

// SharedCodexSqliteDir returns the configured shared CODEX_SQLITE_HOME directory (or empty if disabled).
func (s *Service) SharedCodexSqliteDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.historySharingDisabled {
		return ""
	}
	return s.sharedCodexSqliteDir
}

// CodexEnv builds the child environment for a Codex account, isolating CODEX_HOME (auth.json)
// while pointing CODEX_SQLITE_HOME to the shared local SQLite store when enabled.
func (s *Service) CodexEnv(codexHome string) []string {
	if err := s.SyncCodexConfig(codexHome); err != nil {
		log.Printf("[codex-config] synchronization skipped: %v", err)
	}
	sqliteHome := s.SharedCodexSqliteDir()
	if sqliteHome != "" && !sharedCodexHistoryReady(codexHome, sqliteHome) {
		var count int
		if s.db != nil && s.db.QueryRow(`SELECT COUNT(*) FROM accounts WHERE provider='codex' AND home_path=?`, codexHome).Scan(&count) == nil && count > 0 {
			if err := s.ensureSharedSessionsForHome(codexHome); err != nil {
				log.Printf("[codex-history] sharing deferred: %v", err)
			}
		}
	}
	if sqliteHome != "" && !sharedCodexHistoryReady(codexHome, sqliteHome) {
		sqliteHome = ""
	}
	return providers.FilteredEnvWithCodexHomeAndSqlite(codexHome, sqliteHome)
}

// EnsureAllCodexSharedSessions links all currently registered Codex accounts to the shared sessions dir.
func (s *Service) EnsureAllCodexSharedSessions() error {
	if s.sharedCodexSessionsDir == "" {
		return nil
	}
	accs, err := s.List("codex")
	if err != nil {
		return err
	}
	var firstErr error
	for _, a := range accs {
		if a.HomePath == "" {
			continue
		}
		if err := s.ensureSharedSessionsForHome(a.HomePath); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// SharesCodexSessions reports whether two CODEX_HOME directories resolve their `sessions` folder
// to the same physical directory on disk (making direct cross-account Native Resume possible).
func SharesCodexSessions(homeA, homeB string) bool {
	if strings.TrimSpace(homeA) == "" || strings.TrimSpace(homeB) == "" {
		return false
	}
	for _, name := range sharedCodexDirectories {
		if !sameHistoryDirectory(filepath.Join(homeA, name), filepath.Join(homeB, name)) {
			return false
		}
	}
	return true
}

func isReparsePoint(p string) bool {
	fi, err := os.Lstat(p)
	if err != nil {
		return false
	}
	// On Windows, NTFS Directory Junctions report ModeIrregular or ModeSymlink depending on Go version.
	return fi.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0
}

func createDirJunctionOrSymlink(linkPath, targetDir string) error {
	if runtime.GOOS == "windows" {
		// mklink /J creates an NTFS Directory Junction without requiring Administrator privileges.
		cmd := config.HideWindow(exec.Command("cmd.exe", "/C", "mklink", "/J", linkPath, targetDir))
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("mklink /J %s -> %s: %v (%s)", linkPath, targetDir, err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	return os.Symlink(targetDir, linkPath)
}
