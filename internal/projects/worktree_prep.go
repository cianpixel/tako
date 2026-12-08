package projects

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/google/uuid"
)

type preparedWorktreeEntry struct {
	key, projectID, repoPath, root, baseRef, oid, prepPath string
	state                                                  string
	created                                                time.Time
	ready                                                  chan struct{}
	cancel                                                 context.CancelFunc
	err                                                    error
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

// Explicit requests arm a host-wide bounded pool keyed by project, root and base.
func (s *Service) EnsureWorktreePreparedAsync(projectID string, bases ...string) {
	if strings.TrimSpace(projectID) == "" {
		return
	}
	base := ""
	if len(bases) > 0 {
		base = bases[0]
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		effectiveBase, err := s.effectiveWorktreeBase(projectID, base)
		if err != nil {
			return
		}
		base = effectiveBase
		s.prefetchWorktreeBase(ctx, projectID, base)
		_, _ = s.prepareWorktreeSync(ctx, projectID, base)
	}()
}

func (s *Service) prepareWorktreeSync(ctx context.Context, projectID, base string) (*preparedWorktreeEntry, error) {
	base, baseErr := s.effectiveWorktreeBase(projectID, base)
	if baseErr != nil {
		return nil, baseErr
	}
	prj, err := s.Get(projectID)
	if err != nil {
		return nil, err
	}
	settings, err := s.WorktreeSettings()
	if err != nil {
		return nil, err
	}
	if settings.PreparationLimit == 0 {
		return nil, nil
	}
	root, err := s.worktreeRoot(ctx, prj)
	if err != nil {
		return nil, err
	}
	ref, oid, err := resolveWorktreeBaseCommit(ctx, prj.DisplayPath, base)
	if err != nil {
		return nil, err
	}
	key := projectID + "\x00" + config.CanonicalizePath(root) + "\x00" + ref
	for {
		s.prepMu.Lock()
		if s.preparations == nil {
			s.preparations = make(map[string]*preparedWorktreeEntry)
		}
		if current := s.preparations[key]; current != nil {
			current.created = time.Now()
			s.prepMu.Unlock()
			select {
			case <-current.ready:
				return current, current.err
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		if len(s.preparations) < settings.PreparationLimit {
			break
		}
		var victim *preparedWorktreeEntry
		for _, entry := range s.preparations {
			if entry.state == "ready" && (victim == nil || entry.created.Before(victim.created)) {
				victim = entry
			}
		}
		if victim == nil {
			s.prepMu.Unlock()
			return nil, fmt.Errorf("preparation pool is occupied")
		}
		victim.state = "discarding"
		s.prepMu.Unlock()
		release, discardErr := s.lockWorktreeOperations(ctx, victim.projectID)
		if discardErr == nil {
			discardErr = discardPreparedCheckout(ctx, victim.repoPath, victim.prepPath)
			release()
		}
		s.prepMu.Lock()
		if discardErr == nil {
			if s.preparations[victim.key] == victim {
				delete(s.preparations, victim.key)
			}
		} else {
			victim.state = "ready"
		}
		s.prepMu.Unlock()
		if discardErr != nil {
			return nil, discardErr
		}
	}
	prepCtx, cancel := context.WithCancel(ctx)
	entry := &preparedWorktreeEntry{key: key, projectID: projectID, repoPath: prj.DisplayPath, root: root, baseRef: ref, oid: oid, state: "preparing", created: time.Now(), ready: make(chan struct{}), cancel: cancel}
	s.preparations[key] = entry
	s.prepMu.Unlock()
	defer cancel()
	err = s.materializePreparation(prepCtx, entry)
	s.prepMu.Lock()
	entry.err = err
	if err != nil {
		if s.preparations[key] == entry {
			delete(s.preparations, key)
		}
	} else {
		entry.state = "ready"
	}
	close(entry.ready)
	s.prepMu.Unlock()
	return entry, err
}

func (s *Service) materializePreparation(ctx context.Context, entry *preparedWorktreeEntry) error {
	release, err := s.lockWorktreeOperations(ctx, entry.projectID)
	if err != nil {
		return err
	}
	defer release()
	prj, err := s.Get(entry.projectID)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	root, err := s.worktreeRoot(ctx, prj)
	if err != nil {
		return err
	}
	if config.CanonicalizePath(root) != config.CanonicalizePath(entry.root) {
		return fmt.Errorf("worktree root changed during preparation")
	}
	if err := os.MkdirAll(root, 0755); err != nil {
		return err
	}
	listArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "list", "--porcelain", "-z")
	out, err := config.HideWindow(projectGitCommand(ctx, listArgs...)).Output()
	if err != nil {
		return err
	}
	for _, listed := range parseWorktreePorcelain(out, true, prj.DisplayPath) {
		if !listed.isPreparation() || listed.Prunable || config.CanonicalizePath(filepath.Dir(listed.Path)) != config.CanonicalizePath(root) {
			continue
		}
		s.prepMu.Lock()
		held := false
		for _, other := range s.preparations {
			if other != entry && other.prepPath != "" && config.CanonicalizePath(other.prepPath) == config.CanonicalizePath(listed.Path) {
				held = true
				break
			}
		}
		s.prepMu.Unlock()
		if held || !isHealthyPreparedCheckout(listed.Path) || !worktreeMarkerBelongsToRepo(listed.Path, prj.CanonicalPath) {
			continue
		}
		if !preparedCheckoutClean(ctx, listed.Path) {
			return fmt.Errorf("prepared checkout has unexpected edits and was preserved at %s", listed.Path)
		}
		if listed.Head == entry.oid && entry.prepPath == "" {
			s.prepMu.Lock()
			entry.prepPath = listed.Path
			s.prepMu.Unlock()
		} else if err := discardPreparedCheckout(ctx, prj.DisplayPath, listed.Path); err != nil {
			return err
		}
	}
	if entry.prepPath != "" {
		return nil
	}
	s.prepMu.Lock()
	entry.prepPath = filepath.Join(root, WorktreePrepDirPrefix+uuid.NewString())
	s.prepMu.Unlock()
	args := append(gitLongPathArgs(), "-c", "checkout.workers=-1", "-c", "core.hooksPath=/dev/null", "-C", prj.DisplayPath, "worktree", "add", "--lock", "--reason", WorktreePrepLockReason, "--detach", "--", entry.prepPath, entry.oid)
	if out, err := config.HideWindow(projectGitCommand(ctx, args...)).CombinedOutput(); err != nil {
		cleanup, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = discardPreparedCheckout(cleanup, prj.DisplayPath, entry.prepPath)
		return fmt.Errorf("prepare checkout: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func preparedCheckoutClean(ctx context.Context, path string) bool {
	out, err := config.HideWindow(projectGitCommand(ctx, "-C", path, "status", "--porcelain=v1", "--ignored", "--untracked-files=all")).Output()
	return err == nil && len(out) == 0
}

func (s *Service) trimPreparationPool(limit int) {
	s.prepTrimMu.Lock()
	defer s.prepTrimMu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	for {
		s.prepMu.Lock()
		if len(s.preparations) <= limit {
			s.prepMu.Unlock()
			return
		}
		var victim *preparedWorktreeEntry
		for _, entry := range s.preparations {
			if (entry.state == "ready" || entry.state == "preparing") && (victim == nil || entry.created.Before(victim.created)) {
				victim = entry
			}
		}
		if victim == nil {
			s.prepMu.Unlock()
			return
		}
		if victim.state == "preparing" {
			victim.cancel()
			s.prepMu.Unlock()
			select {
			case <-victim.ready:
				continue
			case <-ctx.Done():
				return
			}
		}
		victim.state = "discarding"
		s.prepMu.Unlock()
		release, err := s.lockWorktreeOperations(ctx, victim.projectID)
		if err == nil {
			err = discardPreparedCheckout(ctx, victim.repoPath, victim.prepPath)
			release()
		}
		s.prepMu.Lock()
		if err == nil {
			if s.preparations[victim.key] == victim {
				delete(s.preparations, victim.key)
			}
		} else {
			victim.state = "ready"
		}
		s.prepMu.Unlock()
		if err != nil {
			return
		}
	}
}

func discardPreparedCheckout(ctx context.Context, repoPath, prepPath string) error {
	if prepPath == "" {
		return fmt.Errorf("preparation ownership could not be verified")
	}
	cleanPrep := config.CleanDisplayPath(prepPath)
	adminDir, ok := readWorktreeGitFileAdminDir(cleanPrep)
	if !ok || !worktreeMarkerBelongsToRepo(cleanPrep, config.CanonicalizePath(repoPath)) {
		return fmt.Errorf("preparation ownership could not be verified")
	}
	if locked, reason := readWorktreeLockReasonFromAdmin(adminDir); !locked || reason != WorktreePrepLockReason {
		return fmt.Errorf("preparation ownership could not be verified")
	}
	if !preparedCheckoutClean(ctx, cleanPrep) {
		return fmt.Errorf("prepared checkout has local edits; preserved at %s", cleanPrep)
	}
	cctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	unlockArgs := append(gitLongPathArgs(), "-C", repoPath, "worktree", "unlock", cleanPrep)
	_ = config.HideWindow(projectGitCommand(cctx, unlockArgs...)).Run()
	rmArgs := append(gitLongPathArgs(), "-C", repoPath, "worktree", "remove", "--force", "--force", "--", cleanPrep)
	if err := config.HideWindow(projectGitCommand(cctx, rmArgs...)).Run(); err != nil {
		_ = config.HideWindow(projectGitCommand(cctx, "-C", repoPath, "worktree", "lock", "--reason", WorktreePrepLockReason, cleanPrep)).Run()
		return err
	}
	return nil
}

// DiscardProjectPreparations removes any background prepared worktrees owned by projectID (e.g. on project delete).
func (s *Service) DiscardProjectPreparations(ctx context.Context, projectID string) {
	release, err := s.lockWorktreeOperations(ctx, projectID)
	if err != nil {
		return
	}
	defer release()
	s.discardProjectPreparations(ctx, projectID)
}

func (s *Service) discardProjectPreparations(ctx context.Context, projectID string) {
	prj, err := s.Get(projectID)
	if err != nil {
		return
	}
	s.prepMu.Lock()
	for key, entry := range s.preparations {
		if entry.projectID == projectID {
			entry.cancel()
			delete(s.preparations, key)
		}
	}
	s.prepMu.Unlock()
	args := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "list", "--porcelain", "-z")
	out, err := config.HideWindow(projectGitCommand(ctx, args...)).Output()
	if err != nil {
		return
	}
	for _, entry := range parseWorktreePorcelain(out, true, prj.DisplayPath) {
		if entry.isPreparation() {
			_ = discardPreparedCheckout(ctx, prj.DisplayPath, entry.Path)
		}
	}
	if root, err := s.worktreeRoot(ctx, prj); err == nil {
		removeEmptyWorktreeParentDir(root)
	}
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
	settings, settingsErr := s.WorktreeSettings()
	if settingsErr != nil || settings.PreparationLimit == 0 {
		return false
	}
	if _, err := os.Lstat(targetPath); err == nil {
		return false
	}

	root, err := s.worktreeRoot(ctx, prj)
	if err != nil {
		return false
	}
	s.prepMu.Lock()
	var claimed *preparedWorktreeEntry
	for _, entry := range s.preparations {
		if entry.projectID != prj.ID || entry.state != "ready" || config.CanonicalizePath(entry.root) != config.CanonicalizePath(root) {
			continue
		}
		if claimed == nil || entry.oid == targetOID {
			claimed = entry
		}
		if entry.oid == targetOID {
			break
		}
	}
	if claimed == nil {
		s.prepMu.Unlock()
		return false
	}
	claimed.state = "claimed"
	prepPath := claimed.prepPath
	s.prepMu.Unlock()
	defer func() {
		s.prepMu.Lock()
		if s.preparations[claimed.key] == claimed {
			delete(s.preparations, claimed.key)
		}
		s.prepMu.Unlock()
	}()
	if !isHealthyPreparedCheckout(prepPath) || !worktreeMarkerBelongsToRepo(prepPath, prj.CanonicalPath) || !preparedCheckoutClean(ctx, prepPath) {
		return false
	}

	cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	// Align HEAD to targetOID if the repo advanced or a non-default base was chosen.
	headOut, headErr := config.HideWindow(projectGitCommand(cctx, "-C", prepPath, "rev-parse", "--verify", "HEAD")).Output()
	if headErr != nil {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return false
	}
	if strings.TrimSpace(string(headOut)) != targetOID {
		resetArgs := append(gitLongPathArgs(), "-c", "checkout.workers=-1", "-C", prepPath, "reset", "--hard", targetOID)
		if config.HideWindow(projectGitCommand(cctx, resetArgs...)).Run() != nil {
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
	if config.HideWindow(projectGitCommand(cctx, moveArgs...)).Run() != nil {
		discardPreparedCheckout(ctx, prj.DisplayPath, prepPath)
		return false
	}

	// Create the requested branch without tracking upstream (mirrors Orca's --no-track).
	coArgs := append(gitLongPathArgs(), "-C", targetPath, "checkout", "--no-track", "-b", branch, targetOID)
	if config.HideWindow(projectGitCommand(cctx, coArgs...)).Run() != nil {
		// Roll back the moved checkout cleanly so fallback `git worktree add` has a clean slate.
		unlockArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "unlock", targetPath)
		_ = config.HideWindow(projectGitCommand(cctx, unlockArgs...)).Run()
		rmArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "remove", "--force", "--force", "--", targetPath)
		_ = config.HideWindow(projectGitCommand(cctx, rmArgs...)).Run()
		pruneArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "prune", "--expire", "now")
		_ = config.HideWindow(projectGitCommand(cctx, pruneArgs...)).Run()
		return false
	}

	unlockArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "unlock", targetPath)
	_ = config.HideWindow(projectGitCommand(cctx, unlockArgs...)).Run()

	// Warm the next background checkout asynchronously.
	return true
}
