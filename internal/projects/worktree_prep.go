package projects

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/tako-dev/tako/internal/config"
)

type preparedWorktreeSlot struct {
	mu       sync.Mutex
	prepPath string
	busy     bool
}

func (s *Service) getPrepSlot(projectID string) *preparedWorktreeSlot {
	s.prepMu.Lock()
	defer s.prepMu.Unlock()
	if s.prepSlots == nil {
		s.prepSlots = make(map[string]*preparedWorktreeSlot)
	}
	slot := s.prepSlots[projectID]
	if slot == nil {
		slot = &preparedWorktreeSlot{}
		s.prepSlots[projectID] = slot
	}
	return slot
}

func defaultWorktreeBaseDir(repoDisplayPath string) string {
	return filepath.Join(filepath.Dir(repoDisplayPath), ".tako-worktrees", filepath.Base(repoDisplayPath))
}

func isHealthyPreparedCheckout(prepPath string) bool {
	if prepPath == "" {
		return false
	}
	info, err := os.Stat(prepPath)
	if err != nil || !info.IsDir() {
		return false
	}
	adminDir, ok := readWorktreeGitFileAdminDir(prepPath)
	if !ok {
		return false
	}
	locked, reason := readWorktreeLockReasonFromAdmin(adminDir)
	return locked && reason == WorktreePrepLockReason
}

// EnsureWorktreePreparedAsync warms a hidden, locked detached checkout in the background for projectID
// so subsequent CreateWorktree calls can materialize a new branch nearly instantaneously (mirrors Orca).
func (s *Service) EnsureWorktreePreparedAsync(projectID string) {
	if strings.TrimSpace(projectID) == "" {
		return
	}
	slot := s.getPrepSlot(projectID)
	slot.mu.Lock()
	if slot.busy {
		slot.mu.Unlock()
		return
	}
	slot.busy = true
	slot.mu.Unlock()

	go func() {
		defer func() {
			slot.mu.Lock()
			slot.busy = false
			slot.mu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		_ = s.prepareWorktreeSync(ctx, projectID, slot)
	}()
}

func (s *Service) prepareWorktreeSync(ctx context.Context, projectID string, slot *preparedWorktreeSlot) error {
	prj, err := s.Get(projectID)
	if err != nil {
		return err
	}

	slot.mu.Lock()
	existing := slot.prepPath
	slot.mu.Unlock()
	if isHealthyPreparedCheckout(existing) {
		return nil
	}

	// Ensure repository is Git and has a valid HEAD commit.
	baseRef, targetOID, err := resolveWorktreeBaseCommit(ctx, prj.DisplayPath, "")
	if err != nil || targetOID == "" {
		return err
	}
	_ = baseRef

	wtBase := defaultWorktreeBaseDir(prj.DisplayPath)
	if err := os.MkdirAll(wtBase, 0o755); err != nil {
		return err
	}

	// Discover or clean up any pre-existing preparation checkouts from a previous daemon run.
	if adopted := s.adoptOrCleanupExistingPreps(ctx, prj.DisplayPath, wtBase); adopted != "" {
		slot.mu.Lock()
		if slot.prepPath == "" {
			slot.prepPath = adopted
		}
		slot.mu.Unlock()
		return nil
	}

	prepPath := filepath.Join(wtBase, WorktreePrepDirPrefix+uuid.NewString()[:8])
	addArgs := append(
		gitLongPathArgs(),
		"-c", "checkout.workers=-1",
		"-C", prj.DisplayPath,
		"worktree", "add",
		"--lock", "--reason", WorktreePrepLockReason,
		"--detach",
		"--", prepPath, targetOID,
	)
	cmd := config.HideWindow(exec.CommandContext(ctx, "git", addArgs...))
	if _, err := cmd.CombinedOutput(); err != nil {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return err
	}

	if !isHealthyPreparedCheckout(prepPath) {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return nil
	}

	slot.mu.Lock()
	if slot.prepPath == "" || !isHealthyPreparedCheckout(slot.prepPath) {
		slot.prepPath = prepPath
	} else {
		// Another caller populated a healthy prep concurrently; discard ours.
		slot.mu.Unlock()
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return nil
	}
	slot.mu.Unlock()
	return nil
}

func (s *Service) adoptOrCleanupExistingPreps(ctx context.Context, repoPath, wtBase string) string {
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	args := append(gitLongPathArgs(), "-C", repoPath, "worktree", "list", "--porcelain", "-z")
	out, err := config.HideWindow(exec.CommandContext(cctx, "git", args...)).Output()
	var adopted string
	if err == nil {
		for _, entry := range parseWorktreePorcelain(out, true) {
			if !entry.isPreparation() {
				continue
			}
			clean := config.CleanDisplayPath(entry.Path)
			if adopted == "" && !entry.Prunable && isHealthyPreparedCheckout(clean) {
				adopted = clean
				continue
			}
			discardPreparedCheckout(ctx, repoPath, clean)
		}
	}
	if dirEntries, readErr := os.ReadDir(wtBase); readErr == nil {
		for _, de := range dirEntries {
			if !strings.HasPrefix(strings.ToLower(de.Name()), WorktreePrepDirPrefix) {
				continue
			}
			cand := filepath.Join(wtBase, de.Name())
			if adopted != "" && strings.EqualFold(filepath.Clean(cand), filepath.Clean(adopted)) {
				continue
			}
			discardPreparedCheckout(ctx, repoPath, cand)
		}
	}
	return adopted
}

func discardPreparedCheckout(ctx context.Context, repoPath, prepPath string) {
	if prepPath == "" {
		return
	}
	cleanPrep := config.CleanDisplayPath(prepPath)
	base := filepath.Base(cleanPrep)
	if !strings.HasPrefix(strings.ToLower(base), WorktreePrepDirPrefix) {
		if adminDir, ok := readWorktreeGitFileAdminDir(cleanPrep); !ok {
			return
		} else if locked, reason := readWorktreeLockReasonFromAdmin(adminDir); !locked || reason != WorktreePrepLockReason {
			return
		}
	}
	cctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	unlockArgs := append(gitLongPathArgs(), "-C", repoPath, "worktree", "unlock", cleanPrep)
	_ = config.HideWindow(exec.CommandContext(cctx, "git", unlockArgs...)).Run()
	rmArgs := append(gitLongPathArgs(), "-C", repoPath, "worktree", "remove", "--force", "--force", "--", cleanPrep)
	if config.HideWindow(exec.CommandContext(cctx, "git", rmArgs...)).Run() != nil {
		_ = removeDirectoryWithWindowsRetry(cleanPrep, 600*time.Millisecond)
		pruneArgs := append(gitLongPathArgs(), "-C", repoPath, "worktree", "prune", "--expire", "now")
		_ = config.HideWindow(exec.CommandContext(cctx, "git", pruneArgs...)).Run()
	}
}

// DiscardProjectPreparations removes any background prepared worktrees owned by projectID (e.g. on project delete).
func (s *Service) DiscardProjectPreparations(ctx context.Context, projectID string) {
	prj, err := s.Get(projectID)
	if err != nil {
		return
	}
	slot := s.getPrepSlot(projectID)
	slot.mu.Lock()
	prepPath := slot.prepPath
	slot.prepPath = ""
	slot.mu.Unlock()

	if prepPath != "" {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
	}
	wtBase := defaultWorktreeBaseDir(prj.DisplayPath)
	if entries, err := os.ReadDir(wtBase); err == nil {
		for _, de := range entries {
			if strings.HasPrefix(strings.ToLower(de.Name()), WorktreePrepDirPrefix) {
				discardPreparedCheckout(ctx, prj.DisplayPath, filepath.Join(wtBase, de.Name()))
			}
		}
	}
	removeEmptyWorktreeParentDir(wtBase)
}

// tryConsumePreparedWorktree claims and finalizes a pre-warmed checkout into targetPath on branch.
// Returns true if the worktree was materialized from the pool, or false if the caller should run `git worktree add`.
func (s *Service) tryConsumePreparedWorktree(
	ctx context.Context,
	prj *Project,
	targetPath string,
	branch string,
	targetOID string,
) bool {
	if targetOID == "" {
		return false
	}
	if _, err := os.Lstat(targetPath); err == nil {
		return false
	}

	slot := s.getPrepSlot(prj.ID)
	slot.mu.Lock()
	prepPath := slot.prepPath
	slot.prepPath = ""
	slot.mu.Unlock()

	if prepPath == "" {
		// Check if a previous session left a healthy prepared checkout on disk.
		wtBase := defaultWorktreeBaseDir(prj.DisplayPath)
		if entries, err := os.ReadDir(wtBase); err == nil {
			for _, de := range entries {
				if strings.HasPrefix(strings.ToLower(de.Name()), WorktreePrepDirPrefix) {
					cand := filepath.Join(wtBase, de.Name())
					if isHealthyPreparedCheckout(cand) {
						prepPath = cand
						break
					}
				}
			}
		}
	}
	if !isHealthyPreparedCheckout(prepPath) {
		return false
	}

	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	// Align HEAD to targetOID if the repo advanced or a non-default base was chosen.
	headOut, headErr := config.HideWindow(exec.CommandContext(cctx, "git", "-C", prepPath, "rev-parse", "--verify", "HEAD")).Output()
	if headErr != nil {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return false
	}
	if strings.TrimSpace(string(headOut)) != targetOID {
		resetArgs := append(gitLongPathArgs(), "-c", "checkout.workers=-1", "-C", prepPath, "reset", "--hard", targetOID)
		if config.HideWindow(exec.CommandContext(cctx, "git", resetArgs...)).Run() != nil {
			discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
			return false
		}
	}

	if !isHealthyPreparedCheckout(prepPath) {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return false
	}

	// Git >= 2.25 requires -f -f to move a locked worktree while preserving its lock.
	moveArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "move", "-f", "-f", prepPath, targetPath)
	if config.HideWindow(exec.CommandContext(cctx, "git", moveArgs...)).Run() != nil {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return false
	}

	// Create the requested branch without tracking upstream (mirrors Orca's --no-track).
	coArgs := append(gitLongPathArgs(), "-C", targetPath, "checkout", "--no-track", "-b", branch, targetOID)
	if config.HideWindow(exec.CommandContext(cctx, "git", coArgs...)).Run() != nil {
		// Roll back the moved checkout cleanly so fallback `git worktree add` has a clean slate.
		unlockArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "unlock", targetPath)
		_ = config.HideWindow(exec.CommandContext(cctx, "git", unlockArgs...)).Run()
		rmArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "remove", "--force", "--force", "--", targetPath)
		_ = config.HideWindow(exec.CommandContext(cctx, "git", rmArgs...)).Run()
		_ = removeDirectoryWithWindowsRetry(targetPath, 500*time.Millisecond)
		pruneArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "prune", "--expire", "now")
		_ = config.HideWindow(exec.CommandContext(cctx, "git", pruneArgs...)).Run()
		return false
	}

	unlockArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "unlock", targetPath)
	_ = config.HideWindow(exec.CommandContext(cctx, "git", unlockArgs...)).Run()

	// Warm the next background checkout asynchronously.
	s.EnsureWorktreePreparedAsync(prj.ID)
	return true
}
