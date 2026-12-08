package daemonrun

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/storage"
)

// RunUninstallHooks performs best-effort cleanup of all Tako-managed agent hooks
// (Codex hooks + trust entries, Antigravity hooks, generated hook scripts, and
// trust cache) and asks any running local daemon to stop before uninstallation.
func RunUninstallHooks() error {
	done := make(chan struct{})
	go func() {
		defer close(done)
		runUninstallHooksBestEffort()
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
	}
	return nil
}

func runUninstallHooksBestEffort() {
	paths, err := config.DefaultPaths()
	if err == nil && paths.DaemonInfoPath != "" {
		stopLocalDaemonBestEffort(paths.DaemonInfoPath)
	}

	hookCmd := detectUninstallHookCommand(paths.DataDir)
	codexHomes := collectUninstallCodexHomes(paths)
	for _, home := range codexHomes {
		_ = accounts.UninstallCodexHooks(home, hookCmd)
	}

	_ = accounts.UninstallAntigravityHooks()

	if paths.DataDir != "" {
		_ = os.RemoveAll(filepath.Join(paths.DataDir, "hooks"))
		_ = os.Remove(filepath.Join(paths.DataDir, "codex-hook-trust.json"))
	}
}

func stopLocalDaemonBestEffort(daemonInfoPath string) {
	raw, err := os.ReadFile(daemonInfoPath)
	if err != nil {
		return
	}
	var info struct {
		Addr       string `json:"addr"`
		LocalToken string `json:"local_token"`
	}
	if json.Unmarshal(raw, &info) != nil || strings.TrimSpace(info.Addr) == "" {
		return
	}
	req, err := http.NewRequest(http.MethodPost, "http://"+strings.TrimSpace(info.Addr)+"/api/v1/daemon/stop", nil)
	if err != nil {
		return
	}
	if info.LocalToken != "" {
		req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	}
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Do(req)
	if err == nil && resp != nil {
		resp.Body.Close()
	}
}

func detectUninstallHookCommand(dataDir string) string {
	if exePath, err := os.Executable(); err == nil && strings.TrimSpace(exePath) != "" {
		clean := filepath.Clean(exePath)
		if runtime.GOOS == "windows" && strings.Contains(clean, " ") {
			return `& "` + clean + `" hook`
		}
		return clean + " hook"
	}
	if dataDir != "" {
		if runtime.GOOS == "windows" {
			return filepath.Join(dataDir, "hooks", "codex-hook.cmd")
		}
		return filepath.Join(dataDir, "hooks", "codex-hook.sh")
	}
	return "tako hook"
}

func collectUninstallCodexHomes(paths config.Paths) []string {
	seen := make(map[string]struct{})
	var homes []string
	add := func(p string) {
		p = strings.TrimSpace(p)
		if p == "" {
			return
		}
		clean := filepath.Clean(p)
		key := clean
		if runtime.GOOS == "windows" {
			key = strings.ToLower(clean)
		}
		if _, dup := seen[key]; dup {
			return
		}
		seen[key] = struct{}{}
		homes = append(homes, clean)
	}

	if envHome := strings.TrimSpace(os.Getenv("CODEX_HOME")); envHome != "" {
		add(envHome)
	}
	if userHome, err := os.UserHomeDir(); err == nil && userHome != "" {
		add(filepath.Join(userHome, ".codex"))
	}

	// Homes recorded in Tako's database.
	if paths.DBPath != "" {
		if _, err := os.Stat(paths.DBPath); err == nil {
			if db, err := storage.Open(paths.DBPath); err == nil {
				svc := accounts.NewService(db.SQL, paths.CodexHomesDir)
				if accs, err := svc.List("codex"); err == nil {
					for _, acc := range accs {
						add(acc.HomePath)
					}
				}
				_ = db.Close()
			}
		}
	}

	// Any managed Codex home directories under ~/.tako/homes/codex.
	if paths.CodexHomesDir != "" {
		if entries, err := os.ReadDir(paths.CodexHomesDir); err == nil {
			for _, entry := range entries {
				if entry.IsDir() {
					add(filepath.Join(paths.CodexHomesDir, entry.Name()))
				}
			}
		}
	}

	// Any homes previously recorded in codex-hook-trust.json.
	if paths.DataDir != "" {
		if raw, err := os.ReadFile(filepath.Join(paths.DataDir, "codex-hook-trust.json")); err == nil {
			var cache struct {
				Homes map[string]json.RawMessage `json:"homes"`
			}
			if json.Unmarshal(raw, &cache) == nil {
				for homeKey := range cache.Homes {
					add(homeKey)
				}
			}
		}
	}

	return homes
}
