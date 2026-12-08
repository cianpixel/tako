package config

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/cianpixel/tako"
)

var AppVersion = tako.Version()

// Paths holds all Tako runtime and data paths on the host.
type Paths struct {
	DataDir        string
	DBPath         string
	DaemonInfoPath string
	CodexHomesDir  string
}

func DefaultPaths() (Paths, error) {
	dataDir := strings.TrimSpace(os.Getenv("TAKO_HOME"))
	if dataDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return Paths{}, err
		}
		dataDir = filepath.Join(home, ".tako")
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return Paths{}, err
	}
	codexHomes := filepath.Join(dataDir, "homes", "codex")
	if err := os.MkdirAll(codexHomes, 0o700); err != nil {
		return Paths{}, err
	}
	return Paths{
		DataDir:        dataDir,
		DBPath:         filepath.Join(dataDir, "tako.db"),
		DaemonInfoPath: filepath.Join(dataDir, "daemon.json"),
		CodexHomesDir:  codexHomes,
	}, nil
}

// CanonicalizePath normalizes filesystem paths consistently so Windows drive letter
// casing, slashes, and \\?\ prefixes never split the same project into duplicates.
func CanonicalizePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	if strings.HasPrefix(p, `\\?\`) && !strings.HasPrefix(p, `\\?\UNC\`) {
		p = strings.TrimPrefix(p, `\\?\`)
	}
	if abs, err := filepath.Abs(p); err == nil {
		p = abs
	}
	p = resolveExistingPathPrefix(p)
	p = filepath.Clean(p)
	if runtime.GOOS == "windows" {
		if normalized, ok := NormalizeWSLPath(p); ok {
			p = normalized
		} else {
			p = strings.ToLower(p)
		}
	}
	return p
}

// Missing checkouts still need the identity of their existing parent (including
// Windows 8.3 aliases). Resolving only the full path changes its identity as soon
// as the leaf disappears, preventing Git's recorded worktree from being matched.
func resolveExistingPathPrefix(p string) string {
	original := p
	var missing []string
	for {
		resolved, err := filepath.EvalSymlinks(p)
		if err == nil {
			for i := len(missing) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, missing[i])
			}
			return resolved
		}
		if !errors.Is(err, os.ErrNotExist) {
			return original
		}
		parent := filepath.Dir(p)
		if parent == p {
			return original
		}
		missing = append(missing, filepath.Base(p))
		p = parent
	}
}

// WSL exposes a case-sensitive Linux filesystem through either Windows UNC alias.
func NormalizeWSLPath(p string) (string, bool) {
	p = strings.ReplaceAll(p, `\`, "/")
	for _, prefix := range []string{"//wsl.localhost/", "//wsl$/"} {
		if strings.HasPrefix(strings.ToLower(p), prefix) {
			rest := p[len(prefix):]
			if rest == "" {
				return "", false
			}
			return `\\wsl.localhost\` + strings.ReplaceAll(rest, "/", `\`), true
		}
	}
	return "", false
}

// CleanDisplayPath returns a readable path preserving original casing where possible.
func CleanDisplayPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	if strings.HasPrefix(p, `\\?\`) && !strings.HasPrefix(p, `\\?\UNC\`) {
		p = strings.TrimPrefix(p, `\\?\`)
	}
	if abs, err := filepath.Abs(p); err == nil {
		p = abs
	}
	return filepath.Clean(p)
}
