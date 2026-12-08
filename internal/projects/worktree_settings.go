package projects

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

type WorktreeSettings struct {
	WorkspaceDir       string `json:"workspace_dir"`
	NestWorkspaces     bool   `json:"nest_workspaces"`
	PreparationLimit   int    `json:"preparation_limit"`
	RefreshBase        bool   `json:"refresh_base"`
	CopyMaxBytes       int64  `json:"copy_max_bytes"`
	CopyMaxEntries     int    `json:"copy_max_entries"`
	CopyTimeoutSeconds int    `json:"copy_timeout_seconds"`
}

type WorktreePathOverride struct {
	BaseBranch     string `json:"base_branch,omitempty"`
	WorkspaceDir   string `json:"workspace_dir"`
	NestWorkspaces *bool  `json:"nest_workspaces,omitempty"`
}

func DefaultWorktreeSettings() WorktreeSettings {
	return WorktreeSettings{WorkspaceDir: "~/tako/workspaces", NestWorkspaces: true, PreparationLimit: 3, RefreshBase: false,
		CopyMaxBytes: 2 << 30, CopyMaxEntries: 50_000, CopyTimeoutSeconds: 30}
}

func (s *Service) readWorktreeSetting(key string, target any) error {
	var raw string
	err := s.db.QueryRow("SELECT value_json FROM settings WHERE key=?", key).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), target)
}

func (s *Service) WorktreeSettings() (WorktreeSettings, error) {
	settings := DefaultWorktreeSettings()
	if err := s.readWorktreeSetting("worktree_settings", &settings); err != nil {
		return settings, err
	}
	return settings, settings.Validate()
}

func (s WorktreeSettings) Validate() error {
	if s.PreparationLimit < 0 || s.PreparationLimit > 3 {
		return fmt.Errorf("preparation limit must be between 0 and 3")
	}
	if s.CopyMaxBytes < 1 || s.CopyMaxBytes > 8<<30 {
		return fmt.Errorf("copy byte limit must be between 1 byte and 8 GiB")
	}
	if s.CopyMaxEntries < 1 || s.CopyMaxEntries > 100_000 {
		return fmt.Errorf("copy entry limit must be between 1 and 100000")
	}
	if s.CopyTimeoutSeconds < 1 || s.CopyTimeoutSeconds > 120 {
		return fmt.Errorf("copy timeout must be between 1 and 120 seconds")
	}
	if strings.IndexByte(s.WorkspaceDir, 0) >= 0 {
		return fmt.Errorf("workspace directory contains a NUL byte")
	}
	if strings.Contains(s.WorkspaceDir, "://") {
		return fmt.Errorf("workspace directory must be a host filesystem path")
	}
	return nil
}

func (s *Service) WorktreeOverride(projectID string) (WorktreePathOverride, error) {
	var override WorktreePathOverride
	err := s.readWorktreeSetting("worktree_paths."+projectID, &override)
	return override, err
}

func (s *Service) SaveWorktreeSettings(settings WorktreeSettings) error {
	if err := settings.Validate(); err != nil {
		return err
	}
	previous, _ := s.WorktreeSettings()
	if err := s.writeWorktreeSetting("worktree_settings", settings); err != nil {
		return err
	}
	limit := settings.PreparationLimit
	if previous.WorkspaceDir != settings.WorkspaceDir || previous.NestWorkspaces != settings.NestWorkspaces {
		limit = 0
	}
	go s.trimPreparationPool(limit)
	return nil
}

func (s *Service) SaveWorktreeOverride(ctx context.Context, projectID string, override WorktreePathOverride) error {
	override.BaseBranch = strings.TrimSpace(override.BaseBranch)
	if override.BaseBranch != "" && (strings.HasPrefix(override.BaseBranch, "-") || !safeBranchRe.MatchString(override.BaseBranch) || strings.Contains(override.BaseBranch, "..")) {
		return fmt.Errorf("invalid base branch name: %q", override.BaseBranch)
	}
	prj, err := s.Get(projectID)
	if err != nil {
		return err
	}
	settings, err := s.WorktreeSettings()
	if err != nil {
		return err
	}
	root, err := resolveWorktreeRoot(ctx, prj.DisplayPath, settings, override)
	if err != nil {
		return err
	}
	if prj.GitBranch != "" {
		if err := verifyWorktreeLocation(ctx, prj.DisplayPath, root); err != nil {
			return err
		}
	}
	previous, _ := s.WorktreeOverride(projectID)
	sameNest := previous.NestWorkspaces == nil && override.NestWorkspaces == nil || previous.NestWorkspaces != nil && override.NestWorkspaces != nil && *previous.NestWorkspaces == *override.NestWorkspaces
	if err := s.writeWorktreeSetting("worktree_paths."+projectID, override); err != nil {
		return err
	}
	if previous.WorkspaceDir != override.WorkspaceDir || !sameNest {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			defer cancel()
			s.DiscardProjectPreparations(ctx, projectID)
		}()
	}
	return nil
}

func (s *Service) writeWorktreeSetting(key string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`, key, string(raw), time.Now().UTC().Format(time.RFC3339))
	return err
}

func (s *Service) worktreeRoot(ctx context.Context, prj *Project) (string, error) {
	settings, err := s.WorktreeSettings()
	if err != nil {
		return "", err
	}
	override, err := s.WorktreeOverride(prj.ID)
	if err != nil {
		return "", err
	}
	root, err := resolveWorktreeRoot(ctx, prj.DisplayPath, settings, override)
	if err != nil {
		return "", err
	}
	if err := verifyWorktreeLocation(ctx, prj.DisplayPath, root); err != nil {
		if _, statErr := os.Lstat(filepath.Join(prj.DisplayPath, ".git")); !os.IsNotExist(statErr) || prj.GitBranch != "" {
			return "", err
		}
	}
	return root, nil
}

func verifyWorktreeLocation(ctx context.Context, repo, target string) error {
	probe, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := config.HideWindow(projectGitCommand(probe, "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir")).Output()
	if err != nil {
		return fmt.Errorf("cannot verify Git metadata location: %w", err)
	}
	common := strings.TrimSpace(string(out))
	if runtime.GOOS == "windows" {
		common = wslHostPath(repo, common)
	}
	if common == "" || isPathAncestorOrEqual(config.CanonicalizePath(common), config.CanonicalizePath(target)) {
		return fmt.Errorf("worktree root cannot be inside Git metadata")
	}
	return nil
}

func (s *Service) WorktreeRoot(ctx context.Context, prj *Project) (string, error) {
	return s.worktreeRoot(ctx, prj)
}

func resolveWorktreeRoot(ctx context.Context, repo string, settings WorktreeSettings, override WorktreePathOverride) (string, error) {
	root := strings.TrimSpace(settings.WorkspaceDir)
	if strings.TrimSpace(override.WorkspaceDir) != "" {
		root = strings.TrimSpace(override.WorkspaceDir)
	}
	if strings.Contains(root, "://") || strings.IndexByte(root, 0) >= 0 {
		return "", fmt.Errorf("workspace directory must be a host filesystem path")
	}
	_, _, wslRepo := parseWSLPath(repo)
	if runtime.GOOS == "windows" && !wslRepo && strings.HasPrefix(root, "/") && !strings.HasPrefix(root, "//") {
		return "", fmt.Errorf("Linux absolute worktree paths require a WSL repository")
	}
	if runtime.GOOS != "windows" && len(root) > 2 && root[1] == ':' {
		return "", fmt.Errorf("Windows drive paths are not available on this host")
	}
	nest := settings.NestWorkspaces
	if override.NestWorkspaces != nil {
		nest = *override.NestWorkspaces
	}
	if root == "" {
		root = "~/tako/workspaces"
	}
	if distro, _, ok := parseWSLPath(repo); ok && runtime.GOOS == "windows" {
		if strings.HasPrefix(root, "~/") || (filepath.IsAbs(root) && !strings.HasPrefix(root, "/")) {
			if _, _, isWSL := parseWSLPath(root); !isWSL {
				probe, cancel := context.WithTimeout(ctx, 3*time.Second)
				defer cancel()
				out, err := config.HideWindow(exec.CommandContext(probe, "wsl.exe", "--distribution", distro, "--exec", "printenv", "HOME")).Output()
				if err != nil {
					return "", fmt.Errorf("resolve WSL home: %w", err)
				}
				home := strings.TrimSpace(string(out))
				if !strings.HasPrefix(home, "/") {
					return "", fmt.Errorf("invalid WSL home")
				}
				if strings.HasPrefix(root, "~/") {
					root = home + "/" + strings.TrimPrefix(root, "~/")
				} else {
					root = home + "/.tako/worktrees"
				}
			}
		}
		if strings.HasPrefix(root, "/") && !strings.HasPrefix(root, "//") {
			root = wslHostPath(repo, root)
		}
		if other, _, ok := parseWSLPath(root); ok && !strings.EqualFold(other, distro) {
			return "", fmt.Errorf("worktrees must stay in the repository's WSL distro")
		}
	} else if strings.HasPrefix(root, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		root = filepath.Join(home, strings.TrimPrefix(root, "~/"))
	}
	if !filepath.IsAbs(root) {
		root = filepath.Join(repo, root)
	}
	if nest {
		root = filepath.Join(root, strings.TrimSuffix(filepath.Base(repo), ".git"))
	}
	root = filepath.Clean(root)
	if strings.IndexByte(root, 0) >= 0 || isPathAncestorOrEqual(filepath.Join(repo, ".git"), root) {
		return "", fmt.Errorf("invalid worktree root")
	}
	return root, nil
}

// An explicit create selection overrides the project's default base ref.
func (s *Service) effectiveWorktreeBase(projectID, requested string) (string, error) {
	if strings.TrimSpace(requested) != "" {
		return strings.TrimSpace(requested), nil
	}
	override, err := s.WorktreeOverride(projectID)
	return override.BaseBranch, err
}
