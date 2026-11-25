package config

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const AppVersion = "0.1.0"

// Paths holds all Tako runtime and data paths on the host.
type Paths struct {
	DataDir        string
	DBPath         string
	DaemonInfoPath string
	CodexHomesDir  string
}

func DefaultPaths() (Paths, error) {
	var base string
	if runtime.GOOS == "windows" {
		base = os.Getenv("LOCALAPPDATA")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return Paths{}, err
			}
			base = filepath.Join(home, "AppData", "Local")
		}
	} else {
		base = os.Getenv("XDG_DATA_HOME")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return Paths{}, err
			}
			base = filepath.Join(home, ".local", "share")
		}
	}
	dataDir := filepath.Join(base, "tako")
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
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		p = resolved
	}
	p = filepath.Clean(p)
	if runtime.GOOS == "windows" {
		p = strings.ToLower(p)
	}
	return p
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
