package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

type gitBranchItem struct {
	Name         string `json:"name"`
	Current      bool   `json:"current"`
	Upstream     string `json:"upstream,omitempty"`
	Remote       bool   `json:"remote"`
	CommittedAt  int64  `json:"committed_at,omitempty"`
	WorktreePath string `json:"worktree_path,omitempty"`
}

func sameWorkspaceDir(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ca := filepath.Clean(filepath.FromSlash(a))
	cb := filepath.Clean(filepath.FromSlash(b))
	if filepath.Separator == '\\' {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

func (s *Server) handleWorkspaceGitBranches(w http.ResponseWriter, r *http.Request) {
	cwd, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	out, stderr, err := runGitReadOnlyCommand(r.Context(), cwd, "for-each-ref", "--sort=-committerdate", "--format=%(HEAD)%00%(refname)%00%(upstream:short)%00%(committerdate:unix)%00%(worktreepath)", "refs/heads", "refs/remotes")
	if err != nil {
		writeErr(w, 400, "GIT_BRANCHES_FAILED", strings.TrimSpace(stderr))
		return
	}
	items := []gitBranchItem{}
	current := ""
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\x00")
		if len(fields) < 3 || strings.HasSuffix(fields[1], "/HEAD") {
			continue
		}
		remote := strings.HasPrefix(fields[1], "refs/remotes/")
		name := strings.TrimPrefix(strings.TrimPrefix(fields[1], "refs/heads/"), "refs/remotes/")
		var committedAt int64
		if len(fields) >= 4 {
			committedAt, _ = strconv.ParseInt(strings.TrimSpace(fields[3]), 10, 64)
		}
		wtPath := ""
		if len(fields) >= 5 {
			candidate := strings.TrimSpace(fields[4])
			if candidate != "" && !sameWorkspaceDir(candidate, cwd) {
				wtPath = filepath.ToSlash(candidate)
			}
		}
		entry := gitBranchItem{
			Name:         name,
			Current:      strings.TrimSpace(fields[0]) == "*",
			Upstream:     fields[2],
			Remote:       remote,
			CommittedAt:  committedAt,
			WorktreePath: wtPath,
		}
		if entry.Current {
			current = name
		}
		items = append(items, entry)
	}
	writeJSON(w, 200, map[string]any{"current": current, "branches": items})
}
func (s *Server) handleWorkspaceGitCheckout(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	branch := strings.TrimSpace(body.Branch)
	if branch == "" || strings.HasPrefix(branch, "-") {
		writeErr(w, 400, "INVALID_BRANCH", "a branch name is required")
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	if status := probeWorkspaceGitStatus(r.Context(), cwd); status.Operation != "" || len(status.Conflicts) > 0 {
		writeErr(w, 409, "GIT_OPERATION_IN_PROGRESS", "finish or abort the current Git operation before switching branches")
		return
	}
	args := []string{"checkout"}
	if body.Remote {
		local := branch
		if _, rest, ok := strings.Cut(branch, "/"); ok {
			local = rest
		}
		if _, _, err := runGitReadOnlyCommand(r.Context(), cwd, "check-ref-format", "--branch", local); err != nil {
			writeErr(w, 400, "INVALID_BRANCH", "invalid tracking branch")
			return
		}
		if _, err := verifyWorkspaceGitRef(r.Context(), cwd, "refs/remotes/"+branch); err != nil {
			writeErr(w, 400, "INVALID_BRANCH", err.Error())
			return
		}
		args = append(args, "--track", "-b", local, branch)
	} else {
		if _, _, err := runGitReadOnlyCommand(r.Context(), cwd, "check-ref-format", "--branch", branch); err != nil {
			writeErr(w, 400, "INVALID_BRANCH", "invalid branch name")
			return
		}
		if body.Create {
			args = append(args, "-b")
		}
		args = append(args, branch)
	}
	output, err := runWorkspaceGitMutation(r.Context(), cwd, args...)
	if err != nil {
		writeErr(w, 409, "GIT_CHECKOUT_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "branch": branch, "output": output, "status": s.publishGitMutation(r.Context(), cwd)})
}

type workspaceGitHistoryCommit struct {
	Hash      string   `json:"hash"`
	Parents   []string `json:"parents"`
	Author    string   `json:"author"`
	Timestamp int64    `json:"timestamp"`
	Subject   string   `json:"subject"`
	Refs      string   `json:"refs"`
}

func resolveWorkspaceDefaultCompareBase(ctx context.Context, cwd, head string) string {
	// Prefer the recorded creation base ref (branch.<name>.base) set when Tako created the worktree (mirrors Orca).
	if symOut, _, symErr := runGitReadOnlyCommand(ctx, cwd, "symbolic-ref", "--quiet", "--short", "HEAD"); symErr == nil {
		if curBranch := strings.TrimSpace(symOut); curBranch != "" {
			if cfgBase, _, cfgErr := runGitReadOnlyCommand(ctx, cwd, "config", "--get", "branch."+curBranch+".base"); cfgErr == nil {
				if recorded := strings.TrimSpace(cfgBase); recorded != "" && recorded != curBranch {
					if oid, vErr := verifyWorkspaceGitRef(ctx, cwd, recorded); vErr == nil && oid != "" {
						return recorded
					}
				}
			}
		}
	}
	for _, candidate := range []string{"origin/main", "main", "origin/master", "master", "@{upstream}"} {
		if oid, err := verifyWorkspaceGitRef(ctx, cwd, candidate); err == nil && oid != head {
			return candidate
		}
	}
	return ""
}

func (s *Server) handleWorkspaceGitHistory(w http.ResponseWriter, r *http.Request) {
	cwd, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	limit := 100
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 && n <= 300 {
		limit = n
	}
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if offset < 0 {
		offset = 0
	}
	if offset > 100000 {
		writeErr(w, 400, "INVALID_PAGE", "history offset is too large")
		return
	}
	items := []workspaceGitHistoryCommit{}
	if _, err := verifyWorkspaceGitRef(r.Context(), cwd, "HEAD"); err != nil {
		writeJSON(w, 200, map[string]any{"items": items, "has_more": false, "branch_only": false})
		return
	}
	scope := strings.TrimSpace(r.URL.Query().Get("scope"))
	base := strings.TrimSpace(r.URL.Query().Get("base"))
	args := []string{"log"}
	branchOnly := false
	if scope == "branch" {
		if base == "" {
			head, _ := verifyWorkspaceGitRef(r.Context(), cwd, "HEAD")
			base = resolveWorkspaceDefaultCompareBase(r.Context(), cwd, head)
		}
		if base != "" {
			if baseOID, err := verifyWorkspaceGitRef(r.Context(), cwd, base); err == nil {
				if headOID, err := verifyWorkspaceGitRef(r.Context(), cwd, "HEAD"); err == nil && baseOID != headOID {
					args = append(args, baseOID+"..HEAD")
					branchOnly = true
				}
			}
		}
		if !branchOnly {
			args = append(args, "HEAD")
		}
	} else {
		args = append(args, "--all", "--topo-order")
	}
	args = append(args, "-z", "--format=%H%x00%P%x00%an%x00%at%x00%s%x00%D", "--max-count="+strconv.Itoa(limit+1), "--skip="+strconv.Itoa(offset))
	out, stderr, err := runGitReadOnlyCommand(r.Context(), cwd, args...)
	if err != nil {
		writeErr(w, 400, "GIT_HISTORY_FAILED", strings.TrimSpace(stderr))
		return
	}
	fields := strings.Split(out, "\x00")
	for index := 0; index+5 < len(fields); index += 6 {
		timestamp, _ := strconv.ParseInt(fields[index+3], 10, 64)
		items = append(items, workspaceGitHistoryCommit{fields[index], strings.Fields(fields[index+1]), fields[index+2], timestamp, fields[index+4], fields[index+5]})
	}
	more := len(items) > limit
	if more {
		items = items[:limit]
	}
	writeJSON(w, 200, map[string]any{"items": items, "has_more": more, "branch_only": branchOnly})
}

type workspaceGitCompare struct {
	Status         string          `json:"status"`
	ErrorMessage   string          `json:"error_message,omitempty"`
	Files          []gitFileChange `json:"files"`
	BaseRef        string          `json:"base_ref"`
	BaseOID        string          `json:"base_oid"`
	HeadOID        string          `json:"head_oid"`
	Commit         string          `json:"commit,omitempty"`
	CommitsAhead   int             `json:"commits_ahead,omitempty"`
	CommitsBehind  int             `json:"commits_behind,omitempty"`
	TotalAdditions int             `json:"total_additions,omitempty"`
	TotalDeletions int             `json:"total_deletions,omitempty"`
}

func readWorkspaceGitCompare(ctx context.Context, cwd, base, commit string) (workspaceGitCompare, error) {
	result := workspaceGitCompare{Files: []gitFileChange{}, BaseRef: base, Status: "ready"}
	if commit != "" {
		oid, err := verifyWorkspaceGitRef(ctx, cwd, commit)
		if err != nil {
			return result, err
		}
		result.Commit = oid
		result.HeadOID = oid
		parent, _, _ := runGitReadOnlyCommand(ctx, cwd, "rev-parse", "--verify", oid+"^1")
		result.BaseOID = strings.TrimSpace(parent)
		if strings.Contains(result.BaseOID, "^") {
			result.BaseOID = ""
		}
		result.BaseRef = result.BaseOID
		if result.BaseOID != "" {
			result.Files = readWorkspaceBranchChanges(ctx, cwd, result.BaseOID+".."+oid)
			for _, f := range result.Files {
				result.TotalAdditions += f.Additions
				result.TotalDeletions += f.Deletions
			}
			return result, nil
		}
		out, _, err := runGitReadOnlyCommand(ctx, cwd, "diff-tree", "--root", "--no-commit-id", "--first-parent", "-r", "-M", "--name-status", "-z", oid)
		if err != nil {
			return result, err
		}
		result.Files = parseWorkspaceNameStatus(out)
		decorateWorkspaceChanges(result.Files, readWorkspaceNumstat(ctx, cwd, "diff-tree", "--root", "--no-commit-id", "--first-parent", "-r", "-M", "--numstat", "-z", oid))
		for _, f := range result.Files {
			result.TotalAdditions += f.Additions
			result.TotalDeletions += f.Deletions
		}
		return result, nil
	}
	head, err := verifyWorkspaceGitRef(ctx, cwd, "HEAD")
	if err != nil {
		return result, nil
	}
	result.HeadOID = head
	if base == "" {
		base = resolveWorkspaceDefaultCompareBase(ctx, cwd, head)
		if base == "" {
			base = "@{upstream}"
		}
	}
	baseOID, err := verifyWorkspaceGitRef(ctx, cwd, base)
	if err != nil {
		if result.BaseRef == "" {
			return result, nil
		}
		return result, err
	}
	result.BaseRef = base
	merge, stderr, err := runGitReadOnlyCommand(ctx, cwd, "merge-base", baseOID, head)
	if err != nil {
		var exitErr *exec.ExitError
		if ctx.Err() == nil && errors.As(err, &exitErr) && exitErr.ExitCode() == 1 && strings.TrimSpace(stderr) == "" {
			result.Status = "no-merge-base"
			result.ErrorMessage = fmt.Sprintf("This branch and %s do not share a merge base, so compare-to-base is unavailable.", base)
			return result, nil
		}
		return result, errorsFromGit(stderr, err)
	}
	result.BaseOID = strings.TrimSpace(merge)
	result.Files = readWorkspaceBranchChanges(ctx, cwd, result.BaseOID+".."+head)
	if countsOut, _, countErr := runGitReadOnlyCommand(ctx, cwd, "rev-list", "--left-right", "--count", baseOID+"..."+head); countErr == nil {
		parts := strings.Fields(strings.TrimSpace(countsOut))
		if len(parts) == 2 {
			result.CommitsBehind, _ = strconv.Atoi(parts[0])
			result.CommitsAhead, _ = strconv.Atoi(parts[1])
		}
	}
	// Deduplicated total line counts from merge-base to working tree (committed + staged + unstaged).
	for _, stat := range readWorkspaceNumstat(ctx, cwd, "diff", "--numstat", "-z", result.BaseOID) {
		result.TotalAdditions += stat[0]
		result.TotalDeletions += stat[1]
	}
	return result, nil
}
func errorsFromGit(stderr string, err error) error {
	if strings.TrimSpace(stderr) != "" {
		return &gitReadError{strings.TrimSpace(stderr)}
	}
	return err
}

type gitReadError struct{ message string }

func (e *gitReadError) Error() string { return e.message }
func (s *Server) handleWorkspaceGitCompare(w http.ResponseWriter, r *http.Request) {
	cwd, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	result, err := readWorkspaceGitCompare(r.Context(), cwd, r.URL.Query().Get("base"), r.URL.Query().Get("commit"))
	if err != nil {
		writeErr(w, 400, "GIT_COMPARE_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, result)
}
