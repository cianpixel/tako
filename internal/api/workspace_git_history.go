package api

import (
	"context"
	"net/http"
	"strconv"
	"strings"
)

type gitBranchItem struct {
	Name     string `json:"name"`
	Current  bool   `json:"current"`
	Upstream string `json:"upstream,omitempty"`
	Remote   bool   `json:"remote"`
}

func (s *Server) handleWorkspaceGitBranches(w http.ResponseWriter, r *http.Request) {
	cwd, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	out, stderr, err := runGitReadOnlyCommand(r.Context(), cwd, "for-each-ref", "--sort=-committerdate", "--format=%(HEAD)%00%(refname)%00%(upstream:short)", "refs/heads", "refs/remotes")
	if err != nil {
		writeErr(w, 400, "GIT_BRANCHES_FAILED", strings.TrimSpace(stderr))
		return
	}
	items := []gitBranchItem{}
	current := ""
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Split(strings.TrimSuffix(line, "\r"), "\x00")
		if len(fields) != 3 || strings.HasSuffix(fields[1], "/HEAD") {
			continue
		}
		remote := strings.HasPrefix(fields[1], "refs/remotes/")
		name := strings.TrimPrefix(strings.TrimPrefix(fields[1], "refs/heads/"), "refs/remotes/")
		entry := gitBranchItem{Name: name, Current: strings.TrimSpace(fields[0]) == "*", Upstream: fields[2], Remote: remote}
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
		writeJSON(w, 200, map[string]any{"items": items, "has_more": false})
		return
	}
	out, stderr, err := runGitReadOnlyCommand(r.Context(), cwd, "log", "--all", "--topo-order", "-z", "--format=%H%x00%P%x00%an%x00%at%x00%s%x00%D", "--max-count="+strconv.Itoa(limit+1), "--skip="+strconv.Itoa(offset))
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
	writeJSON(w, 200, map[string]any{"items": items, "has_more": more})
}

type workspaceGitCompare struct {
	Files   []gitFileChange `json:"files"`
	BaseRef string          `json:"base_ref"`
	BaseOID string          `json:"base_oid"`
	HeadOID string          `json:"head_oid"`
	Commit  string          `json:"commit,omitempty"`
}

func readWorkspaceGitCompare(ctx context.Context, cwd, base, commit string) (workspaceGitCompare, error) {
	result := workspaceGitCompare{Files: []gitFileChange{}, BaseRef: base}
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
			return result, nil
		}
		out, _, err := runGitReadOnlyCommand(ctx, cwd, "diff-tree", "--root", "--no-commit-id", "--first-parent", "-r", "-M", "--name-status", "-z", oid)
		if err != nil {
			return result, err
		}
		result.Files = parseWorkspaceNameStatus(out)
		decorateWorkspaceChanges(result.Files, readWorkspaceNumstat(ctx, cwd, "diff-tree", "--root", "--no-commit-id", "--first-parent", "-r", "-M", "--numstat", "-z", oid))
		return result, nil
	}
	head, err := verifyWorkspaceGitRef(ctx, cwd, "HEAD")
	if err != nil {
		return result, nil
	}
	result.HeadOID = head
	if base == "" {
		for _, candidate := range []string{"origin/main", "main", "origin/master", "master", "@{upstream}"} {
			if oid, err := verifyWorkspaceGitRef(ctx, cwd, candidate); err == nil && oid != head {
				base = candidate
				break
			}
		}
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
		return result, errorsFromGit(stderr, err)
	}
	result.BaseOID = strings.TrimSpace(merge)
	result.Files = readWorkspaceBranchChanges(ctx, cwd, result.BaseOID+".."+head)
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
