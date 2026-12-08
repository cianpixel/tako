package projects

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

// Linked project entries share Git metadata; unrelated repositories remain parallel.
func (s *Service) lockWorktreeOperations(ctx context.Context, projectID string) (func(), error) {
	prj, err := s.Get(projectID)
	if err != nil {
		return nil, err
	}
	key := prj.CanonicalPath
	probe, cancel := context.WithTimeout(ctx, 3*time.Second)
	out, probeErr := config.HideWindow(projectGitCommand(probe, "-C", prj.DisplayPath, "rev-parse", "--path-format=absolute", "--git-common-dir")).Output()
	cancel()
	if probeErr == nil {
		common := strings.TrimSpace(string(out))
		if runtime.GOOS == "windows" {
			common = wslHostPath(prj.DisplayPath, common)
		}
		key = config.CanonicalizePath(common)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// A failed Git probe must not place a mutation under a different lock.
	if probeErr != nil {
		if _, statErr := os.Lstat(filepath.Join(prj.DisplayPath, ".git")); !os.IsNotExist(statErr) {
			return nil, probeErr
		}
		if prj.GitBranch != "" {
			return nil, probeErr
		}
	}
	s.worktreeMu.Lock()
	if s.worktreeLocks == nil {
		s.worktreeLocks = make(map[string]chan struct{})
	}
	gate := s.worktreeLocks[key]
	if gate == nil {
		gate = make(chan struct{}, 1)
		s.worktreeLocks[key] = gate
	}
	s.worktreeMu.Unlock()
	select {
	case gate <- struct{}{}:
		return func() { <-gate }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
