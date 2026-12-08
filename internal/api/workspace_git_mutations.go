package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/cianpixel/tako/internal/config"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

var workspaceGitMutationLocks sync.Map

func lockWorkspaceGit(cwd string) func() {
	key := filepath.Clean(cwd)
	if canonical, err := filepath.EvalSymlinks(key); err == nil {
		key = canonical
	}
	if filepath.Separator == '\\' {
		key = strings.ToLower(key)
	}
	value, _ := workspaceGitMutationLocks.LoadOrStore(key, &sync.Mutex{})
	mutex := value.(*sync.Mutex)
	mutex.Lock()
	return mutex.Unlock
}

type workspaceGitRequest struct {
	CWD        string                  `json:"cwd"`
	Paths      []string                `json:"paths"`
	Path       string                  `json:"path"`
	All        bool                    `json:"all"`
	Untracked  bool                    `json:"untracked"`
	Message    string                  `json:"message"`
	Action     string                  `json:"action"`
	Branch     string                  `json:"branch"`
	Create     bool                    `json:"create"`
	Remote     bool                    `json:"remote"`
	After      string                  `json:"after"`
	StageAll   bool                    `json:"stage_all"`
	Resolution string                  `json:"resolution"`
	Operation  string                  `json:"operation"`
	Entries    []workspaceDiscardEntry `json:"entries"`
}
type workspaceDiscardEntry struct {
	Path      string `json:"path"`
	Untracked bool   `json:"untracked"`
}

func decodeWorkspaceGitRequest(w http.ResponseWriter, r *http.Request) (workspaceGitRequest, string, bool) {
	var body workspaceGitRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		writeErr(w, 400, "BAD_JSON", err.Error())
		return body, "", false
	}
	root, _, err := resolveSafeWorkspacePath(body.CWD, "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return body, "", false
	}
	return body, root, true
}
func safeWorkspaceGitPaths(paths []string) ([]string, error) {
	result := []string{}
	seen := map[string]bool{}
	for _, path := range paths {
		name, err := workspaceMutationPath(path)
		if err != nil {
			return nil, err
		}
		name = filepath.ToSlash(name)
		if !seen[name] {
			seen[name] = true
			result = append(result, name)
		}
	}
	if len(result) > 10000 {
		return nil, errors.New("select at most 10000 paths")
	}
	return result, nil
}
func runWorkspaceGitMutation(ctx context.Context, cwd string, args ...string) (string, error) {
	out, stderr, err := runGitCommandWithTimeout(context.WithoutCancel(ctx), 120*time.Second, cwd, append([]string{"--literal-pathspecs"}, args...)...)
	if err != nil {
		message := strings.TrimSpace(stderr + "\n" + out)
		if message == "" {
			message = err.Error()
		}
		return out, errors.New(message)
	}
	return strings.TrimSpace(out + "\n" + stderr), nil
}
func runWorkspaceGitPaths(ctx context.Context, cwd string, paths []string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 120*time.Second)
	defer cancel()
	args = append(args, "--pathspec-from-file=-", "--pathspec-file-nul")
	command := config.HideWindow(exec.CommandContext(ctx, "git", append([]string{"--literal-pathspecs"}, args...)...))
	command.Dir = cwd
	command.Stdin = strings.NewReader(strings.Join(paths, "\x00") + "\x00")
	output, err := command.CombinedOutput()
	if err != nil {
		return string(output), fmt.Errorf("%s: %w", strings.TrimSpace(string(output)), err)
	}
	return strings.TrimSpace(string(output)), nil
}
func (s *Server) publishGitMutation(ctx context.Context, cwd string) gitStatusResponse {
	invalidateSettledDiffCache()
	defaultCatFilePool.InvalidateRepo(cwd)
	status := probeWorkspaceGitStatus(context.WithoutCancel(ctx), cwd)
	if s.gitWatcher != nil {
		s.gitWatcher.NotifyLocalMutation(cwd, status)
	}
	return status
}

func (s *Server) handleWorkspaceGitStage(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	paths, err := safeWorkspaceGitPaths(body.Paths)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	args := []string{"add", "-A"}
	if body.All || len(paths) == 0 {
		args = append(args, "--", ".")
		_, err = runWorkspaceGitMutation(r.Context(), cwd, args...)
	} else {
		_, err = runWorkspaceGitPaths(r.Context(), cwd, paths, args...)
	}
	if err != nil {
		writeErr(w, 409, "GIT_STAGE_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, s.publishGitMutation(r.Context(), cwd))
}
func (s *Server) handleWorkspaceGitUnstage(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	paths, err := safeWorkspaceGitPaths(body.Paths)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	if !body.All && len(paths) > 0 {
		out, _, err := runGitReadOnlyCommand(r.Context(), cwd, "diff", "--cached", "--name-status", "-z")
		if err == nil {
			selected := map[string]bool{}
			for _, path := range paths {
				selected[path] = true
			}
			for _, entry := range parseWorkspaceNameStatus(out) {
				if entry.OrigPath != "" && (selected[entry.Path] || selected[entry.OrigPath]) {
					paths = append(paths, entry.Path, entry.OrigPath)
				}
			}
		}
		paths, _ = safeWorkspaceGitPaths(paths)
	}
	args := []string{"reset", "HEAD"}
	if _, err := verifyWorkspaceGitRef(r.Context(), cwd, "HEAD"); err != nil {
		args = []string{"rm", "-r", "-f", "--cached", "--ignore-unmatch"}
	}
	if body.All || len(paths) == 0 {
		if args[0] == "rm" {
			args = append(args, "--", ".")
		}
		_, err = runWorkspaceGitMutation(r.Context(), cwd, args...)
	} else {
		_, err = runWorkspaceGitPaths(r.Context(), cwd, paths, args...)
	}
	if err != nil {
		writeErr(w, 409, "GIT_UNSTAGE_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, s.publishGitMutation(r.Context(), cwd))
}

func (s *Server) handleWorkspaceGitDiscard(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	entries := body.Entries
	if len(entries) == 0 && body.Path != "" {
		entries = []workspaceDiscardEntry{{body.Path, body.Untracked}}
	}
	if len(entries) == 0 || len(entries) > 10000 {
		writeErr(w, 400, "INVALID_PATH", "select between 1 and 10000 files")
		return
	}
	status := probeWorkspaceGitStatus(r.Context(), cwd)
	if status.Error != "" {
		writeErr(w, 409, "GIT_STATUS_FAILED", status.Error)
		return
	}
	untracked := map[string]bool{}
	unstaged := map[string]bool{}
	for _, entry := range status.Untracked {
		untracked[entry.Path] = true
	}
	for _, entry := range status.Unstaged {
		unstaged[entry.Path] = true
	}
	seen := map[string]bool{}
	clean := []workspaceDiscardEntry{}
	for _, entry := range entries {
		paths, err := safeWorkspaceGitPaths([]string{entry.Path})
		if err != nil {
			writeErr(w, 400, "INVALID_PATH", err.Error())
			return
		}
		entry.Path = paths[0]
		if seen[entry.Path] {
			continue
		}
		seen[entry.Path] = true
		if (entry.Untracked && !untracked[entry.Path]) || (!entry.Untracked && !unstaged[entry.Path]) {
			writeErr(w, 409, "GIT_STATUS_CHANGED", "file status changed; refresh before discarding: "+entry.Path)
			return
		}
		clean = append(clean, entry)
	}
	root, err := os.OpenRoot(cwd)
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	defer root.Close()
	result, err := s.discardWorkspaceGitFiles(r.Context(), root, clean)
	if err != nil {
		writeErr(w, 409, "DISCARD_FAILED", err.Error())
		return
	}
	s.publishWorkspaceMutation(cwd, result)
	writeJSON(w, 200, map[string]any{"ok": true, "status": s.publishGitMutation(r.Context(), cwd), "history": result.History})
}

func (s *Server) discardWorkspaceGitFiles(ctx context.Context, root *os.Root, entries []workspaceDiscardEntry) (workspaceMutationResult, error) {
	index, _, indexErr := runGitReadOnlyCommand(ctx, root.Name(), "ls-files", "--stage", "-z")
	if indexErr != nil {
		return workspaceMutationResult{}, indexErr
	}
	gitlinks := map[string]bool{}
	for _, record := range strings.Split(index, "\x00") {
		if strings.HasPrefix(record, "160000 ") {
			if _, path, ok := strings.Cut(record, "\t"); ok {
				gitlinks[path] = true
			}
		}
	}
	for _, entry := range entries {
		if gitlinks[entry.Path] {
			return workspaceMutationResult{}, fmt.Errorf("open submodule %s and discard its file changes there; its directory will not be deleted", entry.Path)
		}
		if info, err := root.Lstat(filepath.FromSlash(entry.Path)); err == nil && info.IsDir() {
			return workspaceMutationResult{}, errors.New("discard accepts files only; expand the folder or submodule to select its files")
		}
	}
	state, err := s.workspaceFileOperations().state(root.Name())
	if err != nil {
		return workspaceMutationResult{}, err
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	record := &workspaceHistoryRecord{label: "discard_changes", action: "discard_changes", before: map[string]workspaceSnapshot{}, after: map[string]workspaceSnapshot{}}
	keep := false
	defer func() {
		if !keep {
			releaseHistory(record)
		}
	}()
	tracked := []string{}
	for _, entry := range entries {
		if err := checkWorkspaceMutationLinks(root, filepath.FromSlash(entry.Path)); err != nil {
			return workspaceMutationResult{}, err
		}
		before, err := snapshotWorkspacePath(ctx, root, filepath.FromSlash(entry.Path), state.storage)
		if err != nil {
			return workspaceMutationResult{}, err
		}
		record.before[filepath.FromSlash(entry.Path)] = before
		if !entry.Untracked {
			tracked = append(tracked, entry.Path)
		}
	}
	temporary, err := os.MkdirTemp("", "tako-git-discard-*")
	if err != nil {
		return workspaceMutationResult{}, err
	}
	defer os.RemoveAll(temporary)
	if len(tracked) > 0 {
		command := config.HideWindow(exec.CommandContext(ctx, "git", "--literal-pathspecs", "checkout-index", "--force", "--prefix="+filepath.ToSlash(temporary)+"/", "-z", "--stdin"))
		command.Dir = root.Name()
		command.Stdin = strings.NewReader(strings.Join(tracked, "\x00") + "\x00")
		if out, err := command.CombinedOutput(); err != nil {
			return workspaceMutationResult{}, fmt.Errorf("prepare index files: %s: %w", out, err)
		}
	}
	indexRoot, err := os.OpenRoot(temporary)
	if err != nil {
		return workspaceMutationResult{}, err
	}
	defer indexRoot.Close()
	expectedTracked := map[string]workspaceSnapshot{}
	desiredTracked := map[string]workspaceSnapshot{}
	for _, path := range tracked {
		name := filepath.FromSlash(path)
		after, err := snapshotWorkspacePath(ctx, indexRoot, name, state.storage)
		if err != nil {
			return workspaceMutationResult{}, err
		}
		record.after[name] = after
		expectedTracked[name] = record.before[name]
		desiredTracked[name] = after
	}
	if err := ctx.Err(); err != nil {
		return workspaceMutationResult{}, err
	}
	ctx = context.WithoutCancel(ctx)
	removed := map[string]workspaceSnapshot{}
	restore := map[string]workspaceSnapshot{}
	rollback := func(cause error) error {
		restoreErr := restoreWorkspaceStates(ctx, root, removed, restore)
		if restoreErr != nil {
			state.commit(record)
			keep = true
			return fmt.Errorf("%w; recovery snapshots retained in %s", errors.Join(cause, restoreErr), state.storage)
		}
		return cause
	}
	for _, entry := range entries {
		if !entry.Untracked {
			continue
		}
		name := filepath.FromSlash(entry.Path)
		live, err := snapshotWorkspacePath(ctx, root, name, "")
		if err != nil {
			return workspaceMutationResult{}, rollback(err)
		}
		if !snapshotsEqual(live, record.before[name]) {
			return workspaceMutationResult{}, rollback(fmt.Errorf("%s changed while preparing discard; retry after reviewing it", entry.Path))
		}
		if err := recycleWorkspaceEntry(root, name); err != nil {
			return workspaceMutationResult{}, rollback(err)
		}
		removed[name] = workspaceSnapshot{}
		restore[name] = record.before[name]
		record.after[name] = workspaceSnapshot{}
		record.changes = append(record.changes, workspacePathChange{From: entry.Path, Deleted: true})
	}
	if err := restoreWorkspaceStates(ctx, root, expectedTracked, desiredTracked); err != nil {
		return workspaceMutationResult{}, rollback(err)
	}
	state.commit(record)
	keep = true
	modified := []string{}
	for name := range record.before {
		modified = append(modified, filepath.ToSlash(name))
	}
	return workspaceMutationResult{OK: true, Changes: record.changes, Directories: mutationDirectories(record.changes, record.before), History: state.summary(), ModifiedFiles: modified}, nil
}

func (s *Server) handleWorkspaceGitCommit(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	if strings.TrimSpace(body.Message) == "" {
		writeErr(w, 400, "EMPTY_MESSAGE", "commit message cannot be empty")
		return
	}
	if body.After != "" && body.After != "push" && body.After != "sync" {
		writeErr(w, 400, "INVALID_ACTION", "after must be push or sync")
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	status := probeWorkspaceGitStatus(r.Context(), cwd)
	if len(status.Conflicts) > 0 {
		writeErr(w, 409, "GIT_CONFLICTS", "resolve conflicts before committing")
		return
	}
	if body.StageAll {
		if _, err := runWorkspaceGitMutation(r.Context(), cwd, "add", "-A"); err != nil {
			writeErr(w, 409, "GIT_STAGE_FAILED", err.Error())
			return
		}
	}
	output, err := runWorkspaceGitMutation(r.Context(), cwd, "commit", "-m", strings.TrimSpace(body.Message))
	if err != nil {
		writeErr(w, 409, "GIT_COMMIT_FAILED", err.Error())
		return
	}
	warning := ""
	if body.After != "" {
		action := body.After
		if action == "push" && status.Upstream == "" {
			action = "publish"
		}
		next, err := syncWorkspaceGit(r.Context(), cwd, action)
		output += "\n" + next
		if err != nil {
			warning = "Commit succeeded, but " + body.After + " failed: " + err.Error()
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "output": output, "warning": warning, "status": s.publishGitMutation(r.Context(), cwd)})
}
func syncWorkspaceGit(ctx context.Context, cwd, action string) (string, error) {
	var args []string
	switch action {
	case "fetch":
		args = []string{"fetch", "--all", "--prune"}
	case "pull":
		args = []string{"pull", "--ff-only"}
	case "push":
		args = []string{"push"}
	case "force_push":
		args = []string{"push", "--force-with-lease"}
	case "publish":
		args = []string{"push", "-u", "origin", "HEAD"}
	case "sync":
		if _, err := runWorkspaceGitMutation(ctx, cwd, "pull", "--ff-only"); err != nil {
			return "", err
		}
		args = []string{"push"}
	case "pull_rebase":
		args = []string{"pull", "--rebase", "--autostash"}
	default:
		return "", errors.New("unsupported Git remote action")
	}
	return runWorkspaceGitMutation(ctx, cwd, args...)
}
func (s *Server) handleWorkspaceGitSync(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	output, err := syncWorkspaceGit(r.Context(), cwd, body.Action)
	status := s.publishGitMutation(r.Context(), cwd)
	if err != nil {
		writeJSON(w, 409, map[string]any{"error": map[string]string{"code": "GIT_SYNC_FAILED", "message": err.Error()}, "status": status})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "output": output, "status": status})
}

func (s *Server) handleWorkspaceGitResolve(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	paths, err := safeWorkspaceGitPaths([]string{body.Path})
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	path := paths[0]
	status := probeWorkspaceGitStatus(r.Context(), cwd)
	exists := false
	for _, entry := range status.Conflicts {
		if entry.Path == path {
			exists = true
		}
	}
	if !exists {
		writeErr(w, 409, "GIT_STATUS_CHANGED", "this file no longer has an unresolved conflict")
		return
	}
	switch body.Resolution {
	case "ours", "theirs":
		_, err = runWorkspaceGitMutation(r.Context(), cwd, "checkout", "--"+body.Resolution, "--", path)
	case "delete":
		_, err = runWorkspaceGitMutation(r.Context(), cwd, "rm", "-f", "--", path)
	case "resolved":
		data, readErr := os.ReadFile(filepath.Join(cwd, filepath.FromSlash(path)))
		if readErr == nil && bytes.Contains(data, []byte("<<<<<<< ")) && bytes.Contains(data, []byte("=======\n")) && bytes.Contains(data, []byte(">>>>>>> ")) {
			err = errors.New("conflict markers remain in this file")
		}
	default:
		err = errors.New("choose ours, theirs, delete, or resolved")
	}
	if err == nil && body.Resolution != "delete" {
		_, err = runWorkspaceGitMutation(r.Context(), cwd, "add", "-A", "--", path)
	}
	if err != nil {
		writeErr(w, 409, "GIT_RESOLVE_FAILED", err.Error())
		return
	}
	writeJSON(w, 200, s.publishGitMutation(r.Context(), cwd))
}
func (s *Server) handleWorkspaceGitOperation(w http.ResponseWriter, r *http.Request) {
	body, cwd, ok := decodeWorkspaceGitRequest(w, r)
	if !ok {
		return
	}
	if body.Action != "continue" && body.Action != "abort" {
		writeErr(w, 400, "INVALID_ACTION", "choose continue or abort")
		return
	}
	unlock := lockWorkspaceGit(cwd)
	defer unlock()
	status := probeWorkspaceGitStatus(r.Context(), cwd)
	if status.Operation == "" {
		writeErr(w, 409, "NO_GIT_OPERATION", "no Git operation is in progress")
		return
	}
	if body.Operation != "" && body.Operation != status.Operation {
		writeErr(w, 409, "GIT_OPERATION_CHANGED", "Git operation changed; refresh before continuing")
		return
	}
	if body.Action == "continue" && len(status.Conflicts) > 0 {
		writeErr(w, 409, "GIT_CONFLICTS", "resolve all conflicts before continuing")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 120*time.Second)
	defer cancel()
	command := config.HideWindow(exec.CommandContext(ctx, "git", status.Operation, "--"+body.Action))
	command.Dir = cwd
	command.Env = append(os.Environ(), "GIT_EDITOR=:", "GIT_SEQUENCE_EDITOR=:")
	output, err := command.CombinedOutput()
	next := s.publishGitMutation(r.Context(), cwd)
	if err != nil {
		writeJSON(w, 409, map[string]any{"error": map[string]string{"code": "GIT_OPERATION_FAILED", "message": string(output)}, "status": next})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "output": string(output), "status": next})
}
