package projects

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/tako-dev/tako/internal/config"
)

var (
	ErrNotGitRepo    = errors.New("workspace is not a Git repository")
	ErrWorktreeDirty = errors.New("worktree has uncommitted changes; confirm force remove to proceed")
	ErrMainWorktree  = errors.New("cannot remove the main repository worktree")
	safeBranchRe     = regexp.MustCompile(`^[a-zA-Z0-9._/\-]+$`)
)

type Worktree struct {
	Path          string `json:"path"`
	CanonicalPath string `json:"canonical_path"`
	Name          string `json:"name"`
	Branch        string `json:"branch"`
	Head          string `json:"head,omitempty"`
	IsMain        bool   `json:"is_main"`
	DirtyCount    int    `json:"dirty_count"`
	IsGit         bool   `json:"is_git"`
}

func (s *Service) ListWorktrees(ctx context.Context, projectID string) ([]Worktree, error) {
	prj, err := s.Get(projectID)
	if err != nil {
		return nil, err
	}
	cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	out, err := config.HideWindow(exec.CommandContext(cctx, "git", "-C", prj.DisplayPath, "worktree", "list", "--porcelain")).Output()
	if err != nil {
		// Non-git folder: return single default workspace entry
		return []Worktree{
			{
				Path:          prj.DisplayPath,
				CanonicalPath: prj.CanonicalPath,
				Name:          prj.Name,
				Branch:        "",
				IsMain:        true,
				IsGit:         false,
			},
		}, nil
	}

	var list []Worktree
	var cur *Worktree
	flush := func() {
		if cur == nil || cur.Path == "" {
			return
		}
		cur.Path = config.CleanDisplayPath(cur.Path)
		cur.CanonicalPath = config.CanonicalizePath(cur.Path)
		cur.Name = filepath.Base(cur.Path)
		cur.IsMain = len(list) == 0
		cur.IsGit = true
		cur.DirtyCount = countGitDirty(ctx, cur.Path)
		list = append(list, *cur)
		cur = nil
	}

	for _, rawLine := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			flush()
			continue
		}
		if strings.HasPrefix(line, "worktree ") {
			flush()
			cur = &Worktree{Path: strings.TrimPrefix(line, "worktree ")}
		} else if cur != nil && strings.HasPrefix(line, "HEAD ") {
			h := strings.TrimPrefix(line, "HEAD ")
			if len(h) > 8 {
				h = h[:8]
			}
			cur.Head = h
		} else if cur != nil && strings.HasPrefix(line, "branch ") {
			b := strings.TrimPrefix(line, "branch ")
			b = strings.TrimPrefix(b, "refs/heads/")
			cur.Branch = b
		} else if cur != nil && line == "detached" && cur.Branch == "" {
			cur.Branch = "detached"
		}
	}
	flush()

	if len(list) == 0 {
		list = append(list, Worktree{
			Path:          prj.DisplayPath,
			CanonicalPath: prj.CanonicalPath,
			Name:          prj.Name,
			Branch:        prj.GitBranch,
			IsMain:        true,
			IsGit:         true,
		})
	}
	return list, nil
}

func (s *Service) ListBranches(ctx context.Context, projectID string) ([]string, error) {
	prj, err := s.Get(projectID)
	if err != nil {
		return nil, err
	}
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := config.HideWindow(exec.CommandContext(cctx, "git", "-C", prj.DisplayPath, "for-each-ref", "--format=%(refname:short)", "refs/heads/")).Output()
	if err != nil {
		return []string{}, nil
	}
	var branches []string
	for _, line := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
		if t := strings.TrimSpace(line); t != "" {
			branches = append(branches, t)
		}
	}
	return branches, nil
}

func (s *Service) CreateWorktree(ctx context.Context, projectID, branch, baseBranch, customPath string) (*Worktree, error) {
	prj, err := s.Get(projectID)
	if err != nil {
		return nil, err
	}
	branch = strings.TrimSpace(branch)
	if branch == "" || strings.HasPrefix(branch, "-") || !safeBranchRe.MatchString(branch) || strings.Contains(branch, "..") {
		return nil, fmt.Errorf("invalid branch name: %q", branch)
	}
	baseBranch = strings.TrimSpace(baseBranch)
	if baseBranch != "" && (strings.HasPrefix(baseBranch, "-") || !safeBranchRe.MatchString(baseBranch) || strings.Contains(baseBranch, "..")) {
		return nil, fmt.Errorf("invalid base branch name: %q", baseBranch)
	}

	// Verify repo is Git
	chkCtx, chkCancel := context.WithTimeout(ctx, 5*time.Second)
	defer chkCancel()
	if _, err := config.HideWindow(exec.CommandContext(chkCtx, "git", "-C", prj.DisplayPath, "rev-parse", "--git-dir")).Output(); err != nil {
		return nil, ErrNotGitRepo
	}

	targetPath := strings.TrimSpace(customPath)
	if targetPath == "" {
		safeFolder := strings.NewReplacer("/", "-", `\`, "-", " ", "-").Replace(branch)
		wtBase := filepath.Join(filepath.Dir(prj.DisplayPath), ".tako-worktrees", filepath.Base(prj.DisplayPath))
		if err := os.MkdirAll(wtBase, 0o755); err != nil {
			return nil, fmt.Errorf("create worktree base dir: %w", err)
		}
		targetPath = filepath.Join(wtBase, safeFolder)
	}
	targetPath = config.CleanDisplayPath(targetPath)

	// Check whether branch already exists locally
	refCtx, refCancel := context.WithTimeout(ctx, 5*time.Second)
	defer refCancel()
	branchExists := config.HideWindow(exec.CommandContext(refCtx, "git", "-C", prj.DisplayPath, "show-ref", "--verify", "--quiet", "refs/heads/"+branch)).Run() == nil

	var args []string
	if branchExists {
		args = []string{"-C", prj.DisplayPath, "worktree", "add", "--", targetPath, branch}
	} else {
		args = []string{"-C", prj.DisplayPath, "worktree", "add", "-b", branch, "--", targetPath}
		if baseBranch != "" {
			args = append(args, baseBranch)
		}
	}

	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if out, err := config.HideWindow(exec.CommandContext(cctx, "git", args...)).CombinedOutput(); err != nil {
		return nil, fmt.Errorf("git worktree add failed: %s", strings.TrimSpace(string(out)))
	}

	wts, err := s.ListWorktrees(ctx, projectID)
	if err != nil {
		return nil, err
	}
	targetCanon := config.CanonicalizePath(targetPath)
	for _, wt := range wts {
		if wt.CanonicalPath == targetCanon {
			cp := wt
			return &cp, nil
		}
	}
	return &Worktree{
		Path:          targetPath,
		CanonicalPath: targetCanon,
		Name:          filepath.Base(targetPath),
		Branch:        branch,
		IsMain:        false,
		IsGit:         true,
	}, nil
}

func (s *Service) RemoveWorktree(ctx context.Context, projectID, worktreePath string, force bool) error {
	prj, err := s.Get(projectID)
	if err != nil {
		return err
	}
	targetCanon := config.CanonicalizePath(worktreePath)
	if targetCanon == prj.CanonicalPath {
		return ErrMainWorktree
	}
	if !force && countGitDirty(ctx, worktreePath) > 0 {
		return ErrWorktreeDirty
	}

	args := []string{"-C", prj.DisplayPath, "worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	args = append(args, "--", config.CleanDisplayPath(worktreePath))

	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if out, err := config.HideWindow(exec.CommandContext(cctx, "git", args...)).CombinedOutput(); err != nil {
		return fmt.Errorf("git worktree remove failed: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

func countGitDirty(ctx context.Context, dir string) int {
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := config.HideWindow(exec.CommandContext(cctx, "git", "-C", dir, "status", "--porcelain")).Output()
	if err != nil {
		return 0
	}
	count := 0
	for _, line := range strings.Split(strings.ReplaceAll(string(out), "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) != "" {
			count++
		}
	}
	return count
}
