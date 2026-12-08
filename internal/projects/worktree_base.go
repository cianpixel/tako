package projects

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

type WorktreeBaseRefresh struct {
	Status  string `json:"status"`
	Base    string `json:"base"`
	Message string `json:"message,omitempty"`
}

func worktreeUpstream(ctx context.Context, repo, base string) string {
	local := strings.TrimPrefix(base, "refs/heads/")
	if out, err := config.HideWindow(projectGitCommand(ctx, "-C", repo, "rev-parse", "--symbolic-full-name", local+"@{upstream}")).Output(); err == nil {
		ref := strings.TrimSpace(string(out))
		if strings.HasPrefix(ref, "refs/remotes/") {
			return ref
		}
	}
	remote := strings.TrimPrefix(base, "refs/remotes/")
	if config.HideWindow(projectGitCommand(ctx, "-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/"+local)).Run() == nil || !strings.Contains(remote, "/") {
		remote = "origin/" + local
	}
	if config.HideWindow(projectGitCommand(ctx, "-C", repo, "show-ref", "--verify", "--quiet", "refs/remotes/"+remote)).Run() == nil {
		return "refs/remotes/" + remote
	}
	return ""
}

// Fetch only while prefetching; foreground creation uses cached refs and never waits on the network.
func (s *Service) prefetchWorktreeBase(ctx context.Context, projectID, base string) {
	prj, err := s.Get(projectID)
	if err != nil {
		return
	}
	settings, err := s.WorktreeSettings()
	if err != nil || !settings.RefreshBase {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ref, _, err := resolveWorktreeBaseCommit(ctx, prj.DisplayPath, base)
	if err != nil {
		return
	}
	upstream := worktreeUpstream(ctx, prj.DisplayPath, ref)
	if upstream == "" {
		return
	}
	parts := strings.SplitN(strings.TrimPrefix(upstream, "refs/remotes/"), "/", 2)
	if len(parts) != 2 {
		return
	}
	key := prj.CanonicalPath + "\x00" + upstream
	s.prepMu.Lock()
	if s.baseFetches == nil {
		s.baseFetches = make(map[string]time.Time)
	}
	if time.Since(s.baseFetches[key]) < 30*time.Second {
		s.prepMu.Unlock()
		return
	}
	s.baseFetches[key] = time.Now()
	s.prepMu.Unlock()
	cmd := config.HideWindow(projectGitCommand(ctx, "-C", prj.DisplayPath, "fetch", "--no-tags", "--no-write-fetch-head", "--quiet", "--", parts[0], "+refs/heads/"+parts[1]+":"+upstream))
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never")
	_ = cmd.Run()
}

func refreshWorktreeBase(ctx context.Context, repo, base, oid, createdBranch string) (string, *WorktreeBaseRefresh) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	local := strings.TrimPrefix(base, "refs/heads/")
	if local == createdBranch {
		return oid, nil
	}
	if config.HideWindow(projectGitCommand(ctx, "-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/"+local)).Run() != nil {
		return oid, nil
	}
	upstream := worktreeUpstream(ctx, repo, local)
	if upstream == "" {
		return oid, nil
	}
	out, err := config.HideWindow(projectGitCommand(ctx, "-C", repo, "rev-parse", "--verify", upstream+"^{commit}")).Output()
	if err != nil {
		return oid, nil
	}
	remoteOID := strings.TrimSpace(string(out))
	if remoteOID == oid {
		return oid, nil
	}
	result := &WorktreeBaseRefresh{Base: base, Status: "kept_local", Message: "Base has local commits or diverged; its current commit was kept."}
	if config.HideWindow(projectGitCommand(ctx, "-C", repo, "merge-base", "--is-ancestor", oid, remoteOID)).Run() != nil {
		return oid, result
	}
	list, err := config.HideWindow(projectGitCommand(ctx, "-C", repo, "worktree", "list", "--porcelain", "-z")).Output()
	if err != nil {
		result.Message = "Could not verify base checkout ownership; the base was kept."
		return oid, result
	}
	owner := ""
	for _, entry := range parseWorktreePorcelain(list, true, repo) {
		if entry.Detached && !entry.isPreparation() {
			admin, ok := readWorktreeGitFileAdminDir(entry.Path)
			if !ok {
				result.Message = "Could not inspect a detached checkout; the base was kept."
				return oid, result
			}
			for _, name := range []string{"rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"} {
				if data, err := os.ReadFile(filepath.Join(admin, filepath.FromSlash(name))); err == nil && (strings.TrimSpace(string(data)) == "refs/heads/"+local || strings.TrimSpace(string(data)) == local) {
					result.Message = "Base is reserved by a rebase or bisect; it was kept."
					return oid, result
				}
			}
		}
		if entry.Branch == local {
			if owner != "" {
				return oid, result
			}
			owner = entry.Path
		}
	}
	if owner != "" {
		status, statusErr := config.HideWindow(projectGitCommand(ctx, "-C", owner, "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none")).Output()
		if statusErr != nil || len(status) > 0 {
			result.Status = "checkout_unchanged"
			result.Message = "New workspace uses the cached upstream tip; the base checkout has local changes and was left untouched."
			return remoteOID, result
		}
		currentBranch, branchErr := config.HideWindow(projectGitCommand(ctx, "-C", owner, "symbolic-ref", "--quiet", "--short", "HEAD")).Output()
		currentHead, headErr := config.HideWindow(projectGitCommand(ctx, "-C", owner, "rev-parse", "HEAD")).Output()
		if branchErr != nil || headErr != nil || strings.TrimSpace(string(currentBranch)) != local || strings.TrimSpace(string(currentHead)) != oid {
			result.Status = "checkout_unchanged"
			result.Message = "Base checkout changed during creation and was left untouched."
			return remoteOID, result
		}
		args := append(gitLongPathArgs(), "-C", owner, "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "merge.autoStash=false", "-c", "branch."+local+".mergeOptions=", "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--no-verify-signatures", "--no-stat", "--", remoteOID)
		err = config.HideWindow(projectGitCommand(ctx, args...)).Run()
	} else {
		err = config.HideWindow(projectGitCommand(ctx, "-C", repo, "update-ref", "refs/heads/"+local, remoteOID, oid)).Run()
	}
	if err != nil {
		result.Status = "checkout_unchanged"
		result.Message = "New workspace uses the cached upstream tip; the base checkout could not be fast-forwarded and was left untouched."
		return remoteOID, result
	}
	result.Status = "updated"
	result.Message = "Base fast-forwarded to its cached upstream tip."
	return remoteOID, result
}
