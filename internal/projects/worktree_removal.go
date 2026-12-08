package projects

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

var (
	ErrWorktreeLocked    = errors.New("worktree is locked; unlock or confirm force remove to proceed")
	ErrWorktreeSubmodule = errors.New("worktree contains initialized submodules; confirm force remove to proceed")
)

type PreservedBranch struct {
	Branch string `json:"branch"`
	Head   string `json:"head,omitempty"`
}

type RemoveWorktreeResult struct {
	Removed         string           `json:"removed"`
	DeletedBranch   string           `json:"deleted_branch,omitempty"`
	PreservedBranch *PreservedBranch `json:"preserved_branch,omitempty"`
}

func isProtectedDefaultBranchName(name, mainWorktreeBranch string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	switch n {
	case "", "detached", "head", "main", "master", "develop", "trunk":
		return true
	}
	if mainWorktreeBranch != "" && strings.EqualFold(n, strings.TrimSpace(mainWorktreeBranch)) {
		return true
	}
	return false
}

func isPathAncestorOrEqual(ancestorCanon, candidateCanon string) bool {
	if ancestorCanon == "" || candidateCanon == "" {
		return false
	}
	a := strings.TrimRight(filepath.Clean(ancestorCanon), `\/`)
	c := strings.TrimRight(filepath.Clean(candidateCanon), `\/`)
	_, _, wslPath := parseWSLPath(a)
	if runtime.GOOS == "windows" && !wslPath {
		a = strings.ToLower(a)
		c = strings.ToLower(c)
	}
	if a == c {
		return true
	}
	return strings.HasPrefix(c, a+string(filepath.Separator))
}

func isDangerousWorktreeRemovalPath(targetCanon, repoCanon string) bool {
	if targetCanon == "" {
		return true
	}
	clean := filepath.Clean(targetCanon)
	// Reject drive roots (e.g. C:\) and filesystem root (/)
	if filepath.Dir(clean) == clean {
		return true
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		homeCanon := config.CanonicalizePath(home)
		if strings.EqualFold(clean, filepath.Clean(homeCanon)) {
			return true
		}
	}
	// Never allow deleting the main repository or an ancestor directory of the main repository.
	if isPathAncestorOrEqual(clean, repoCanon) {
		return true
	}
	return false
}

func worktreeMarkerBelongsToRepo(worktreePath, repoCanon string) bool {
	adminDir, ok := readWorktreeGitFileAdminDir(worktreePath)
	if !ok || adminDir == "" {
		return false
	}
	adminCanon := config.CanonicalizePath(adminDir)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := config.HideWindow(projectGitCommand(ctx, "-C", repoCanon, "rev-parse", "--path-format=absolute", "--git-common-dir")).Output()
	if err != nil {
		return false
	}
	commonPath := strings.TrimSpace(string(out))
	if runtime.GOOS == "windows" {
		commonPath = wslHostPath(repoCanon, commonPath)
	}
	expectedPrefix := config.CanonicalizePath(filepath.Join(commonPath, "worktrees"))
	if config.CanonicalizePath(filepath.Dir(adminCanon)) != expectedPrefix {
		return false
	}
	backlink, err := os.ReadFile(filepath.Join(adminDir, "gitdir"))
	if err != nil {
		return false
	}
	backlinkPath := filepath.FromSlash(strings.TrimSpace(string(backlink)))
	if runtime.GOOS == "windows" {
		backlinkPath = wslHostPath(worktreePath, backlinkPath)
	}
	if !filepath.IsAbs(backlinkPath) {
		backlinkPath = filepath.Join(adminDir, backlinkPath)
	}
	return config.CanonicalizePath(backlinkPath) == config.CanonicalizePath(filepath.Join(worktreePath, ".git"))
}

func containsSubmoduleCheckout(ctx context.Context, worktreePath string) bool {
	if adminDir, ok := readWorktreeGitFileAdminDir(worktreePath); ok {
		if info, err := os.Stat(filepath.Join(adminDir, "modules")); err == nil && info.IsDir() {
			if entries, readErr := os.ReadDir(filepath.Join(adminDir, "modules")); readErr == nil && len(entries) > 0 {
				return true
			}
		}
	}
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	args := append(gitLongPathArgs(), "-C", worktreePath, "ls-files", "--stage", "-z")
	out, err := config.HideWindow(projectGitCommand(cctx, args...)).Output()
	if err != nil || len(out) == 0 {
		return false
	}
	for _, entry := range bytes.Split(out, []byte{0}) {
		s := string(entry)
		if !strings.HasPrefix(s, "160000 ") {
			continue
		}
		if tab := strings.IndexByte(s, '\t'); tab >= 0 {
			rel := filepath.FromSlash(s[tab+1:])
			if _, statErr := os.Lstat(filepath.Join(worktreePath, rel, ".git")); statErr == nil {
				return true
			}
		}
	}
	return false
}

func countBlockingWorktreeDirty(ctx context.Context, worktreePath string, toleratedSharedDirs []string) (int, error) {
	cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	args := append(
		gitLongPathArgs(),
		"-C", worktreePath,
		"status", "--porcelain=v1", "-z",
		"--untracked-files=all",
		"--ignore-submodules=none",
	)
	out, err := config.HideWindow(projectGitCommand(cctx, args...)).Output()
	if err != nil {
		return 0, fmt.Errorf("cannot verify worktree changes: %w", err)
	}
	tolerated := make(map[string]bool, len(toleratedSharedDirs))
	for _, rel := range toleratedSharedDirs {
		norm := strings.Trim(strings.ReplaceAll(rel, `\`, "/"), "/")
		if norm != "" {
			tolerated[norm] = true
		}
	}

	parts := bytes.Split(out, []byte{0})
	count := 0
	for i := 0; i < len(parts); i++ {
		line := string(parts[i])
		if len(line) < 4 {
			continue
		}
		x, y := line[0], line[1]
		p := strings.TrimRight(strings.ReplaceAll(line[3:], `\`, "/"), "/")
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			if i+1 < len(parts) {
				i++
			}
		}
		if x == '?' && y == '?' && len(tolerated) > 0 {
			skip := false
			for shared := range tolerated {
				if p == shared || strings.HasPrefix(p, shared+"/") {
					skip = true
					break
				}
			}
			if skip {
				continue
			}
		}
		count++
	}
	return count, nil
}

func unlinkConfiguredSharedLinks(worktreePath string, sharedDirs []string) {
	for _, rel := range sharedDirs {
		cand := filepath.Join(worktreePath, filepath.FromSlash(rel))
		info, err := os.Lstat(cand)
		if err != nil {
			continue
		}
		// Only unlink reparse points / symlinks (os.Remove removes a Windows directory junction without recursing).
		if info.Mode()&os.ModeSymlink != 0 || info.Mode()&os.ModeIrregular != 0 {
			_ = os.Remove(cand)
		} else if runtime.GOOS == "windows" && info.IsDir() {
			// On Go/Windows, directory junctions have ModeSymlink or ModeReparsePoint; os.Remove removes an empty dir or junction safely without deleting target contents.
			_ = os.Remove(cand)
		}
	}
}

func removeEmptyWorktreeParentDir(wtBase string) {
	if wtBase == "" {
		return
	}
	entries, err := os.ReadDir(wtBase)
	if err == nil && len(entries) == 0 {
		_ = os.Remove(wtBase)
		outer := filepath.Dir(wtBase)
		if strings.EqualFold(filepath.Base(outer), ".tako-worktrees") {
			if outerEntries, outerErr := os.ReadDir(outer); outerErr == nil && len(outerEntries) == 0 {
				_ = os.Remove(outer)
			}
		}
	}
}

// RemoveWorktreeWithResult removes a Git worktree safely on Windows/POSIX and performs Orca-style post-removal branch cleanup.
func (s *Service) RemoveWorktreeWithResult(ctx context.Context, projectID, worktreePath string, force bool) (*RemoveWorktreeResult, error) {
	return s.inspectOrRemoveWorktree(ctx, projectID, worktreePath, force, false)
}

func (s *Service) CheckWorktreeRemoval(ctx context.Context, projectID, worktreePath string, force bool) error {
	_, err := s.inspectOrRemoveWorktree(ctx, projectID, worktreePath, force, true)
	return err
}

func (s *Service) inspectOrRemoveWorktree(ctx context.Context, projectID, worktreePath string, force, checkOnly bool) (*RemoveWorktreeResult, error) {
	release, lockErr := s.lockWorktreeOperations(ctx, projectID)
	if lockErr != nil {
		return nil, lockErr
	}
	defer release()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	prj, err := s.Get(projectID)
	if err != nil {
		return nil, err
	}
	cleanTarget := config.CleanDisplayPath(worktreePath)
	targetCanon := config.CanonicalizePath(cleanTarget)
	if targetCanon == prj.CanonicalPath {
		return nil, ErrMainWorktree
	}
	if isDangerousWorktreeRemovalPath(targetCanon, prj.CanonicalPath) {
		return nil, fmt.Errorf("refusing to remove protected path: %s", cleanTarget)
	}

	// Inspect current registered worktrees for lock state, nested worktrees, and branch/HEAD metadata.
	var matchedEntry *porcelainWorktreeEntry
	var mainBranch string
	listCtx, listCancel := context.WithTimeout(ctx, 4*time.Second)
	listArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "list", "--porcelain", "-z")
	porcelainOut, listErr := config.HideWindow(projectGitCommand(listCtx, listArgs...)).Output()
	listCancel()
	if listErr != nil {
		return nil, fmt.Errorf("cannot verify registered worktrees: %w", listErr)
	}
	if listErr == nil {
		entries := parseWorktreePorcelain(porcelainOut, true, prj.DisplayPath)
		for idx := range entries {
			e := &entries[idx]
			eCanon := config.CanonicalizePath(e.Path)
			if idx == 0 && e.Branch != "" {
				mainBranch = e.Branch
			}
			if eCanon == targetCanon {
				cp := *e
				matchedEntry = &cp
				continue
			}
			// Never allow removing a folder that contains another registered worktree.
			if !e.Prunable && isPathAncestorOrEqual(targetCanon, eCanon) {
				return nil, fmt.Errorf("refusing to remove directory containing nested worktree %q", e.Path)
			}
		}
	}
	if mainBranch == "" {
		mainBranch = prj.GitBranch
	}

	if matchedEntry != nil && matchedEntry.Locked && matchedEntry.LockReason != WorktreePrepLockReason && !force {
		if matchedEntry.LockReason != "" {
			return nil, fmt.Errorf("%w (%s)", ErrWorktreeLocked, matchedEntry.LockReason)
		}
		return nil, ErrWorktreeLocked
	}

	// Verify target on disk if present.
	targetExists := false
	if st, statErr := os.Lstat(cleanTarget); statErr == nil {
		if st.Mode()&os.ModeSymlink != 0 || !st.IsDir() {
			return nil, fmt.Errorf("refusing to remove non-directory worktree path: %s", cleanTarget)
		}
		targetExists = true
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return nil, fmt.Errorf("cannot inspect worktree directory: %w", statErr)
	}

	sharedDirs := loadConfiguredSharedDirectories(prj.DisplayPath)
	markerOwned := targetExists && worktreeMarkerBelongsToRepo(cleanTarget, prj.CanonicalPath)
	if targetExists && !markerOwned {
		return nil, fmt.Errorf("refusing to delete folder without a verified worktree marker: %s", cleanTarget)
	}
	if matchedEntry == nil && targetExists {
		return nil, fmt.Errorf("refusing to delete unregistered worktree: %s", cleanTarget)
	}

	if targetExists && !force {
		if containsSubmoduleCheckout(ctx, cleanTarget) {
			return nil, ErrWorktreeSubmodule
		}
		dirty, err := countBlockingWorktreeDirty(ctx, cleanTarget, sharedDirs)
		if err != nil {
			return nil, err
		}
		if dirty > 0 {
			return nil, ErrWorktreeDirty
		}
		if err := verifyIgnoredWorktreeFiles(ctx, cleanTarget, prj.DisplayPath); err != nil {
			return nil, err
		}
	}

	if checkOnly {
		return &RemoveWorktreeResult{Removed: cleanTarget}, nil
	}

	// Capture checked-out local branch and HEAD commit before deleting the worktree.
	branchName := ""
	branchHead := ""
	if matchedEntry != nil {
		branchName = matchedEntry.Branch
		branchHead = matchedEntry.Head
	}
	if targetExists && (branchName == "" || branchHead == "") {
		probeCtx, probeCancel := context.WithTimeout(ctx, 3*time.Second)
		if branchName == "" {
			if bOut, bErr := config.HideWindow(projectGitCommand(probeCtx, "-C", cleanTarget, "symbolic-ref", "--quiet", "--short", "HEAD")).Output(); bErr == nil {
				branchName = strings.TrimSpace(string(bOut))
			}
		}
		if branchHead == "" {
			if hOut, hErr := config.HideWindow(projectGitCommand(probeCtx, "-C", cleanTarget, "rev-parse", "--verify", "HEAD")).Output(); hErr == nil {
				branchHead = strings.TrimSpace(string(hOut))
			}
		}
		probeCancel()
	}

	var detachedPreserved *PreservedBranch
	if branchName == "" && matchedEntry != nil && matchedEntry.Detached {
		var preserveErr error
		detachedPreserved, preserveErr = preserveDetachedWorktreeHead(ctx, prj.DisplayPath, cleanTarget, branchHead)
		if preserveErr != nil {
			return nil, preserveErr
		}
	}

	// Unlink shared junctions/symlinks first so recursive tree removal never touches shared targets.
	if targetExists && len(sharedDirs) > 0 {
		unlinkConfiguredSharedLinks(cleanTarget, sharedDirs)
	}

	if matchedEntry != nil && matchedEntry.Locked {
		uCtx, uCancel := context.WithTimeout(ctx, 4*time.Second)
		uArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "unlock", cleanTarget)
		_ = config.HideWindow(projectGitCommand(uCtx, uArgs...)).Run()
		uCancel()
	}

	rmArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "remove")
	if force {
		rmArgs = append(rmArgs, "--force", "--force")
	}
	rmArgs = append(rmArgs, "--", cleanTarget)

	rmCtx, rmCancel := context.WithTimeout(ctx, 12*time.Second)
	rmOut, rmErr := config.HideWindow(projectGitCommand(rmCtx, rmArgs...)).CombinedOutput()
	rmCancel()

	if rmErr != nil {
		msgLower := strings.ToLower(strings.TrimSpace(string(rmOut)))
		if !force && (strings.Contains(msgLower, "modified or untracked") || strings.Contains(msgLower, "use --force")) {
			return nil, ErrWorktreeDirty
		}
		if targetExists {
			return nil, fmt.Errorf("git worktree remove failed; folder was not recursively deleted: %s (%w)", strings.TrimSpace(string(rmOut)), rmErr)
		}
	}

	// Prune stale worktree admin metadata so the branch is immediately unlocked for cleanup or reuse.
	pruneCtx, pruneCancel := context.WithTimeout(ctx, 5*time.Second)
	pruneArgs := append(gitLongPathArgs(), "-C", prj.DisplayPath, "worktree", "prune", "--expire", "now")
	_ = config.HideWindow(projectGitCommand(pruneCtx, pruneArgs...)).Run()
	pruneCancel()

	if root, err := s.worktreeRoot(ctx, prj); err == nil {
		removeEmptyWorktreeParentDir(root)
	}

	res := &RemoveWorktreeResult{Removed: cleanTarget, PreservedBranch: detachedPreserved}
	if !isProtectedDefaultBranchName(branchName, mainBranch) {
		deleted, preserved := s.deleteBranchAfterWorktreeRemoval(ctx, prj.DisplayPath, branchName, branchHead)
		if deleted != "" {
			res.DeletedBranch = deleted
		} else if preserved != nil {
			res.PreservedBranch = preserved
		}
	}
	return res, nil
}

// deleteBranchAfterWorktreeRemoval safely deletes merged/unmodified local branches while preserving any branch with unmerged commits.
// Mirrors Orca's deleteBranchAfterWorktreeRemoval (worktree-branch-removal.ts).
func (s *Service) deleteBranchAfterWorktreeRemoval(
	ctx context.Context,
	repoPath string,
	branchName string,
	branchHead string,
) (deletedBranch string, preserved *PreservedBranch) {
	if branchName == "" || strings.ContainsRune(branchName, 0) {
		return "", nil
	}
	// Verify branch ref still exists locally.
	chkCtx, chkCancel := context.WithTimeout(ctx, 3*time.Second)
	exists := config.HideWindow(projectGitCommand(chkCtx, "-C", repoPath, "show-ref", "--verify", "--quiet", "refs/heads/"+branchName)).Run() == nil
	chkCancel()
	if !exists {
		return "", nil
	}

	// Do not touch if checked out in another active worktree.
	if isBranchCheckedOutInAnyWorktree(ctx, repoPath, branchName) {
		return "", nil
	}

	trySafeDelete := func() (bool, string) {
		dCtx, dCancel := context.WithTimeout(ctx, 5*time.Second)
		defer dCancel()
		out, err := config.HideWindow(projectGitCommand(dCtx, "-C", repoPath, "branch", "-d", "--", branchName)).CombinedOutput()
		if err == nil {
			return true, ""
		}
		return false, strings.ToLower(string(out))
	}

	if ok, errText := trySafeDelete(); ok {
		return branchName, nil
	} else if strings.Contains(errText, "checked out at") || strings.Contains(errText, "used by worktree") {
		pCtx, pCancel := context.WithTimeout(ctx, 4*time.Second)
		pArgs := append(gitLongPathArgs(), "-C", repoPath, "worktree", "prune", "--expire", "now")
		_ = config.HideWindow(projectGitCommand(pCtx, pArgs...)).Run()
		pCancel()
		if ok2, _ := trySafeDelete(); ok2 {
			return branchName, nil
		}
	}

	// Squash merges change commit OIDs so `git branch -d` fails even when 100% of tree changes are in base.
	if branchHead != "" && localBranchHasNoUnmergedChanges(ctx, repoPath, branchName, branchHead) {
		if !isBranchCheckedOutInAnyWorktree(ctx, repoPath, branchName) {
			uCtx, uCancel := context.WithTimeout(ctx, 5*time.Second)
			err := config.HideWindow(projectGitCommand(uCtx, "-C", repoPath, "update-ref", "-d", "refs/heads/"+branchName, branchHead)).Run()
			uCancel()
			if err == nil {
				cfgCtx, cfgCancel := context.WithTimeout(ctx, 3*time.Second)
				_ = config.HideWindow(projectGitCommand(cfgCtx, "-C", repoPath, "config", "--remove-section", "branch."+branchName)).Run()
				cfgCancel()
				return branchName, nil
			}
		}
	}

	return "", &PreservedBranch{
		Branch: branchName,
		Head:   branchHead,
	}
}

func isBranchCheckedOutInAnyWorktree(ctx context.Context, repoPath, branchName string) bool {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	args := append(gitLongPathArgs(), "-C", repoPath, "worktree", "list", "--porcelain", "-z")
	out, err := config.HideWindow(projectGitCommand(cctx, args...)).Output()
	if err != nil {
		return true
	}
	for _, e := range parseWorktreePorcelain(out, true, repoPath) {
		if !e.Prunable && e.Branch == branchName {
			return true
		}
	}
	return false
}

func localBranchHasNoUnmergedChanges(ctx context.Context, repoPath, branchName, branchHead string) bool {
	cctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()

	var candidates []string
	if cfgOut, err := config.HideWindow(projectGitCommand(cctx, "-C", repoPath, "config", "--get", "branch."+branchName+".base")).Output(); err == nil {
		if b := strings.TrimSpace(string(cfgOut)); b != "" {
			candidates = append(candidates, b)
		}
	}
	candidates = append(candidates, "origin/main", "main", "origin/master", "master")

	var targetRef string
	for _, cand := range candidates {
		if cand == "" || cand == branchName || cand == "refs/heads/"+branchName {
			continue
		}
		if out, err := config.HideWindow(projectGitCommand(cctx, "-C", repoPath, "rev-parse", "--verify", "--quiet", cand+"^{commit}")).Output(); err == nil {
			if strings.TrimSpace(string(out)) != "" {
				targetRef = cand
				break
			}
		}
	}
	if targetRef == "" {
		return false
	}

	// 1. Fast patch-equivalence check via `git cherry <targetRef> <branchHead>`: if no line starts with '+', every commit is patch-equivalent.
	if cherryOut, err := config.HideWindow(projectGitCommand(cctx, "-C", repoPath, "cherry", targetRef, branchHead)).Output(); err == nil {
		hasUnmergedPatch := false
		for _, line := range strings.Split(strings.ReplaceAll(string(cherryOut), "\r\n", "\n"), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "+") {
				hasUnmergedPatch = true
				break
			}
		}
		if !hasUnmergedPatch {
			return true
		}
	}

	// 2. Squash-merge tree equivalence via `git merge-tree --write-tree <targetRef> <branchHead>`:
	// If merging branchHead onto targetRef yields the exact same tree OID as targetRef^{tree}, branchHead introduces zero unmerged changes.
	targetTreeOut, treeErr := config.HideWindow(projectGitCommand(cctx, "-C", repoPath, "rev-parse", "--verify", targetRef+"^{tree}")).Output()
	if treeErr != nil {
		return false
	}
	mergeTreeOut, mtErr := config.HideWindow(projectGitCommand(cctx, "-C", repoPath, "merge-tree", "--write-tree", targetRef, branchHead)).Output()
	if mtErr != nil {
		return false
	}
	mergedTreeOID := strings.Fields(strings.TrimSpace(string(mergeTreeOut)))
	if len(mergedTreeOID) > 0 && mergedTreeOID[0] == strings.TrimSpace(string(targetTreeOut)) {
		return true
	}
	return false
}
