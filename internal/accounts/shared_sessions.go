package accounts

import (
	"fmt"
	"io"
	"io/fs"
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
	return s.EnsureAllCodexSharedSessions()
}

// SharedCodexSqliteDir returns the configured shared CODEX_SQLITE_HOME directory (or empty if disabled).
func (s *Service) SharedCodexSqliteDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.sharedCodexSqliteDir
}

// CodexEnv builds the child environment for a Codex account, isolating CODEX_HOME (auth.json)
// while pointing CODEX_SQLITE_HOME to the shared local SQLite store when enabled.
func (s *Service) CodexEnv(codexHome string) []string {
	return providers.FilteredEnvWithCodexHomeAndSqlite(codexHome, s.SharedCodexSqliteDir())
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

// ensureSharedSessionsForHome ensures `<codexHome>/sessions` points to `s.sharedCodexSessionsDir`.
// If `<codexHome>/sessions` is a regular directory containing files, those files are safely moved
// into the shared directory first (keeping the larger file on name collision) so no history is lost.
func (s *Service) ensureSharedSessionsForHome(codexHome string) error {
	if s.sharedCodexSessionsDir == "" || strings.TrimSpace(codexHome) == "" {
		return nil
	}
	sharedCanon := config.CanonicalizePath(s.sharedCodexSessionsDir)
	linkPath := filepath.Join(codexHome, "sessions")

	// If this CODEX_HOME already owns the canonical shared sessions dir (e.g. ~/.codex), nothing to link.
	if config.CanonicalizePath(linkPath) == sharedCanon {
		return os.MkdirAll(linkPath, 0o700)
	}

	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		return err
	}

	// Automatic per-account SQLite goal merging is intentionally disabled for now:
	// s.ensureSharedSqliteGoalsForHome(codexHome)

	// Check existing entry at `<codexHome>/sessions`
	fi, lstatErr := os.Lstat(linkPath)
	if lstatErr == nil {
		// Already a symlink / NTFS junction?
		if resolved, err := filepath.EvalSymlinks(linkPath); err == nil {
			if config.CanonicalizePath(resolved) == sharedCanon {
				return nil
			}
		}
		if fi.Mode()&os.ModeSymlink != 0 || isReparsePoint(linkPath) {
			// Points somewhere else — remove link only (never its target) and recreate.
			if err := os.Remove(linkPath); err != nil {
				return fmt.Errorf("remove stale sessions link %s: %w", linkPath, err)
			}
		} else if fi.IsDir() {
			// Regular directory: safely merge existing rollout files into the shared directory first.
			if err := mergeDirInto(linkPath, s.sharedCodexSessionsDir); err != nil {
				return fmt.Errorf("merge existing sessions from %s: %w", linkPath, err)
			}
			if err := os.RemoveAll(linkPath); err != nil {
				return fmt.Errorf("replace sessions dir %s: %w", linkPath, err)
			}
		} else {
			return fmt.Errorf("unexpected non-directory at %s", linkPath)
		}
	}

	return createDirJunctionOrSymlink(linkPath, s.sharedCodexSessionsDir)
}

// SharesCodexSessions reports whether two CODEX_HOME directories resolve their `sessions` folder
// to the same physical directory on disk (making direct cross-account Native Resume possible).
func SharesCodexSessions(homeA, homeB string) bool {
	if strings.TrimSpace(homeA) == "" || strings.TrimSpace(homeB) == "" {
		return false
	}
	sessA := filepath.Join(homeA, "sessions")
	sessB := filepath.Join(homeB, "sessions")
	fiA, errA := os.Stat(sessA)
	fiB, errB := os.Stat(sessB)
	if errA == nil && errB == nil && os.SameFile(fiA, fiB) {
		return true
	}
	resA, errA := filepath.EvalSymlinks(sessA)
	resB, errB := filepath.EvalSymlinks(sessB)
	if errA != nil || errB != nil {
		return false
	}
	return config.CanonicalizePath(resA) == config.CanonicalizePath(resB)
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

func mergeDirInto(srcRoot, dstRoot string) error {
	return filepath.WalkDir(srcRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, err := filepath.Rel(srcRoot, path)
		if err != nil || rel == "." {
			return nil
		}
		dstPath := filepath.Join(dstRoot, rel)
		if d.IsDir() {
			return os.MkdirAll(dstPath, 0o700)
		}
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o700); err != nil {
			return err
		}
		srcInfo, err := d.Info()
		if err != nil {
			return nil
		}
		if dstInfo, statErr := os.Stat(dstPath); statErr == nil {
			// Keep whichever file is larger (more turns) so we never regress history.
			if dstInfo.Size() >= srcInfo.Size() {
				return nil
			}
		}
		if err := os.Rename(path, dstPath); err == nil {
			return nil
		}
		// Cross-volume fallback: copy then remove.
		return copyFile(path, dstPath)
	})
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tako.tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}
