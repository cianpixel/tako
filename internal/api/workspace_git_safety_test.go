package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
)

func sourceTestGit(t *testing.T, cwd string, args ...string) string {
	t.Helper()
	command := exec.Command("git", args...)
	command.Dir = cwd
	data, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, data)
	}
	return strings.TrimSpace(string(data))
}
func sourceTestRepo(t *testing.T) string {
	t.Helper()
	cwd := t.TempDir()
	sourceTestGit(t, cwd, "init", "-q", "-b", "main")
	for _, pair := range [][2]string{{"user.name", "Source Control test"}, {"user.email", "test@example.invalid"}, {"commit.gpgsign", "false"}, {"core.autocrlf", "false"}, {"core.hooksPath", filepath.Join(cwd, "owned-empty-hooks")}} {
		sourceTestGit(t, cwd, "config", pair[0], pair[1])
	}
	return cwd
}
func sourceTestWrite(t *testing.T, cwd, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(filepath.Join(cwd, path)), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cwd, path), []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}
func sourceTestRequest(t *testing.T, handler http.HandlerFunc, body any) *httptest.ResponseRecorder {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	handler(response, httptest.NewRequest("POST", "/", bytes.NewReader(data)))
	return response
}
func sourceTestOK(t *testing.T, response *httptest.ResponseRecorder) {
	t.Helper()
	if response.Code != 200 {
		t.Fatalf("HTTP %d: %s", response.Code, response.Body.String())
	}
}

func TestSourceControlUnicodeRenameAndUnbornUnstage(t *testing.T) {
	cwd := sourceTestRepo(t)
	server := &Server{}
	defer server.Close()
	name := "tiếng Việt.txt"
	sourceTestWrite(t, cwd, name, "one\ntwo\nthree\nfour\nfive\n")
	status := parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Untracked) != 1 || status.Untracked[0].Path != name || status.Untracked[0].Additions != 5 {
		t.Fatalf("Unicode or newline accounting: %+v", status)
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitStage, map[string]any{"cwd": cwd, "paths": []string{name}}))
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitUnstage, map[string]any{"cwd": cwd, "paths": []string{name}}))
	if status := parseGitPorcelainStatus(context.Background(), cwd); len(status.Staged) != 0 || len(status.Untracked) != 1 {
		t.Fatalf("unborn unstage changed working files: %+v", status)
	}
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "initial")
	sourceTestGit(t, cwd, "mv", name, "renamed.txt")
	sourceTestWrite(t, cwd, "renamed.txt", "one\ntwo\nthree\nfour\nfive\nsix\n")
	sourceTestGit(t, cwd, "add", "renamed.txt")
	status = parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Staged) != 1 || status.Staged[0].OrigPath != name || status.Staged[0].Additions != 1 {
		t.Fatalf("rename metadata: %+v", status.Staged)
	}
	response := httptest.NewRecorder()
	server.handleWorkspaceGitFileDiff(response, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "path": {"renamed.txt"}, "staged": {"true"}}.Encode(), nil))
	sourceTestOK(t, response)
	var diff gitFileDiffResponse
	json.Unmarshal(response.Body.Bytes(), &diff)
	if diff.Original != "one\ntwo\nthree\nfour\nfive\n" || diff.Modified != diff.Original+"six\n" {
		t.Fatalf("rename lost its original side: %+v", diff)
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitUnstage, map[string]any{"cwd": cwd, "paths": []string{"renamed.txt"}}))
	if status := parseGitPorcelainStatus(context.Background(), cwd); len(status.Staged) != 0 {
		t.Fatalf("unstage rename left its old deletion staged: %+v", status.Staged)
	}
}

func TestSourceControlDiscardPreflightAndUndo(t *testing.T) {
	cwd := sourceTestRepo(t)
	server := &Server{}
	defer server.Close()
	for _, name := range []string{"a.txt", "b.txt"} {
		sourceTestWrite(t, cwd, name, "index\n")
	}
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "initial")
	for _, name := range []string{"a.txt", "b.txt"} {
		sourceTestWrite(t, cwd, name, "local edits\n")
	}
	for _, entry := range []workspaceDiscardEntry{{Path: "a.txt", Untracked: true}, {Path: ".git", Untracked: true}, {Path: ".git/config", Untracked: true}, {Path: "../outside", Untracked: true}} {
		response := sourceTestRequest(t, server.handleWorkspaceGitDiscard, map[string]any{"cwd": cwd, "entries": []workspaceDiscardEntry{entry}})
		if response.Code < 400 {
			t.Fatalf("accepted unsafe or stale discard %+v", entry)
		}
	}
	if _, err := os.Stat(filepath.Join(cwd, ".git", "config")); err != nil {
		t.Fatal("discard damaged Git metadata")
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitDiscard, map[string]any{"cwd": cwd, "entries": []workspaceDiscardEntry{{Path: "a.txt"}, {Path: "b.txt"}}}))
	for _, name := range []string{"a.txt", "b.txt"} {
		data, _ := os.ReadFile(filepath.Join(cwd, name))
		if string(data) != "index\n" {
			t.Fatalf("discard did not restore index: %q", data)
		}
	}
	root, _ := os.OpenRoot(cwd)
	defer root.Close()
	if _, err := server.workspaceFileOperations().apply(context.Background(), root, workspaceFileOperation{Action: "undo"}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a.txt", "b.txt"} {
		data, _ := root.ReadFile(name)
		if string(data) != "local edits\n" {
			t.Fatalf("batch undo lost edits: %q", data)
		}
	}
	sourceTestWrite(t, cwd, "a.txt", "new external edit\n")
	if _, err := server.workspaceFileOperations().apply(context.Background(), root, workspaceFileOperation{Action: "redo"}); err == nil {
		t.Fatal("redo discard overwrote external edits")
	}
	data, _ := root.ReadFile("a.txt")
	if string(data) != "new external edit\n" {
		t.Fatal("conflicting discard damaged data")
	}
	root.Mkdir("nested", 0755)
	root.WriteFile("nested/owned.txt", []byte("keep nested data"), 0644)
	if _, err := server.discardWorkspaceGitFiles(context.Background(), root, []workspaceDiscardEntry{{Path: "nested"}}); err == nil {
		t.Fatal("discard accepted a submodule/directory")
	}
	if _, err := root.Stat("nested/owned.txt"); err != nil {
		t.Fatal("discard removed nested data")
	}
}

func TestSourceControlConflictLifecycle(t *testing.T) {
	cwd := sourceTestRepo(t)
	server := &Server{}
	defer server.Close()
	sourceTestWrite(t, cwd, "file.txt", "base\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "base")
	sourceTestGit(t, cwd, "checkout", "-qb", "other")
	sourceTestWrite(t, cwd, "file.txt", "incoming\n")
	sourceTestGit(t, cwd, "commit", "-qam", "other")
	sourceTestGit(t, cwd, "checkout", "-q", "main")
	sourceTestWrite(t, cwd, "file.txt", "current\n")
	sourceTestGit(t, cwd, "commit", "-qam", "main")
	merge := func() {
		command := exec.Command("git", "merge", "other")
		command.Dir = cwd
		if err := command.Run(); err == nil {
			t.Fatal("fixture did not conflict")
		}
	}
	merge()
	status := parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Conflicts) != 1 || status.Operation != "merge" || len(status.Staged) != 0 || len(status.Unstaged) != 0 {
		t.Fatalf("misclassified conflict: %+v", status)
	}
	response := sourceTestRequest(t, server.handleWorkspaceGitOperation, map[string]any{"cwd": cwd, "action": "continue"})
	if response.Code != 409 {
		t.Fatal("continued with unresolved conflicts")
	}
	response = sourceTestRequest(t, server.handleWorkspaceGitOperation, map[string]any{"cwd": cwd, "action": "abort", "operation": "rebase"})
	if response.Code != 409 || probeWorkspaceGitStatus(context.Background(), cwd).Operation != "merge" {
		t.Fatal("stale operation request changed the current merge")
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitOperation, map[string]any{"cwd": cwd, "action": "abort"}))
	merge()
	response = sourceTestRequest(t, server.handleWorkspaceGitResolve, map[string]any{"cwd": cwd, "path": "file.txt", "resolution": "resolved"})
	if response.Code != 409 {
		t.Fatal("staged unresolved conflict markers")
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitResolve, map[string]any{"cwd": cwd, "path": "file.txt", "resolution": "ours"}))
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitOperation, map[string]any{"cwd": cwd, "action": "continue"}))
	status = parseGitPorcelainStatus(context.Background(), cwd)
	if status.Operation != "" || len(status.Conflicts) > 0 {
		t.Fatalf("merge did not finish: %+v", status)
	}
	data, _ := os.ReadFile(filepath.Join(cwd, "file.txt"))
	if string(data) != "current\n" {
		t.Fatal("ours resolution selected the wrong side")
	}
}

func TestSourceControlHistoricalCompareAndPartialRemoteFailure(t *testing.T) {
	cwd := sourceTestRepo(t)
	server := &Server{}
	defer server.Close()
	sourceTestWrite(t, cwd, "file.txt", "initial\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "initial")
	initial := sourceTestGit(t, cwd, "rev-parse", "HEAD")
	sourceTestGit(t, cwd, "checkout", "-qb", "feature")
	sourceTestWrite(t, cwd, "file.txt", "feature\n")
	sourceTestGit(t, cwd, "commit", "-qam", "feature")
	feature := sourceTestGit(t, cwd, "rev-parse", "HEAD")
	for _, options := range [][2]string{{"main", ""}, {"", initial}, {"", feature}} {
		comparison, err := readWorkspaceGitCompare(context.Background(), cwd, options[0], options[1])
		if err != nil || len(comparison.Files) != 1 {
			t.Fatalf("comparison %+v: %+v %v", options, comparison, err)
		}
	}
	response := httptest.NewRecorder()
	server.handleWorkspaceGitHistory(response, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}}.Encode(), nil))
	sourceTestOK(t, response)
	var history struct {
		Items []workspaceGitHistoryCommit `json:"items"`
	}
	json.Unmarshal(response.Body.Bytes(), &history)
	if len(history.Items) != 2 || history.Items[0].Hash != feature || len(history.Items[0].Parents) != 1 || history.Items[0].Parents[0] != initial {
		t.Fatalf("history graph metadata: %+v", history)
	}
	response = httptest.NewRecorder()
	server.handleWorkspaceGitFileDiff(response, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "path": {"file.txt"}, "committed": {"true"}, "commit": {initial}}.Encode(), nil))
	sourceTestOK(t, response)
	var diff gitFileDiffResponse
	json.Unmarshal(response.Body.Bytes(), &diff)
	if diff.Original != "" || diff.Modified != "initial\n" {
		t.Fatalf("root commit comparison read live HEAD: %+v", diff)
	}
	sourceTestWrite(t, cwd, "file.txt", "next\n")
	sourceTestGit(t, cwd, "add", ".")
	response = sourceTestRequest(t, server.handleWorkspaceGitCommit, map[string]any{"cwd": cwd, "message": "committed despite missing remote", "after": "push"})
	sourceTestOK(t, response)
	var partial struct {
		Warning string            `json:"warning"`
		Status  gitStatusResponse `json:"status"`
	}
	json.Unmarshal(response.Body.Bytes(), &partial)
	if partial.Warning == "" || len(partial.Status.Staged) > 0 || partial.Status.HeadOID == feature {
		t.Fatalf("partial success lost the committed state: %+v", partial)
	}
}

func TestSourceControlLargePathBatchDoesNotUseCommandLine(t *testing.T) {
	cwd := sourceTestRepo(t)
	server := &Server{}
	defer server.Close()
	paths := make([]string, 800)
	for index := range paths {
		paths[index] = strings.Repeat("long-name-", 8) + strconv.Itoa(index) + ".txt"
		sourceTestWrite(t, cwd, paths[index], "line\n")
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitStage, map[string]any{"cwd": cwd, "paths": paths}))
	status := parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Staged) != len(paths) {
		t.Fatalf("staged %d of %d paths", len(status.Staged), len(paths))
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitUnstage, map[string]any{"cwd": cwd, "paths": paths}))
	status = parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Staged) != 0 || len(status.Untracked) != len(paths) {
		t.Fatal("large unborn unstage lost files")
	}
}

func TestSourceControlRemoteBranchesAndConcurrentStage(t *testing.T) {
	source := sourceTestRepo(t)
	sourceTestWrite(t, source, "initial.txt", "initial\n")
	sourceTestGit(t, source, "add", ".")
	sourceTestGit(t, source, "commit", "-qm", "initial")
	sourceTestGit(t, source, "checkout", "-qb", "feature")
	sourceTestWrite(t, source, "feature.txt", "feature\n")
	sourceTestGit(t, source, "add", ".")
	sourceTestGit(t, source, "commit", "-qm", "feature")
	bare := filepath.Join(t.TempDir(), "remote.git")
	sourceTestGit(t, source, "clone", "--bare", source, bare)
	cwd := sourceTestRepo(t)
	sourceTestGit(t, cwd, "remote", "add", "origin", bare)
	sourceTestGit(t, cwd, "fetch", "origin")
	server := &Server{}
	defer server.Close()
	response := httptest.NewRecorder()
	server.handleWorkspaceGitBranches(response, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}}.Encode(), nil))
	sourceTestOK(t, response)
	var branches struct {
		Branches []gitBranchItem `json:"branches"`
	}
	json.Unmarshal(response.Body.Bytes(), &branches)
	found := false
	for _, branch := range branches.Branches {
		if branch.Name == "origin/feature" && branch.Remote {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing remote tracking branch: %+v", branches)
	}
	sourceTestOK(t, sourceTestRequest(t, server.handleWorkspaceGitCheckout, map[string]any{"cwd": cwd, "branch": "origin/feature", "remote": true}))
	if got := sourceTestGit(t, cwd, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"); got != "origin/feature" {
		t.Fatalf("remote checkout detached HEAD: %s", got)
	}
	var wait sync.WaitGroup
	failures := make(chan string, 2)
	for group := 0; group < 2; group++ {
		paths := []string{}
		for index := 0; index < 80; index++ {
			name := strconv.Itoa(group) + "-" + strconv.Itoa(index) + ".txt"
			sourceTestWrite(t, cwd, name, "stage\n")
			paths = append(paths, name)
		}
		wait.Add(1)
		go func(paths []string) {
			defer wait.Done()
			data, _ := json.Marshal(map[string]any{"cwd": cwd, "paths": paths})
			response := httptest.NewRecorder()
			server.handleWorkspaceGitStage(response, httptest.NewRequest("POST", "/", bytes.NewReader(data)))
			if response.Code != 200 {
				failures <- response.Body.String()
			}
		}(paths)
	}
	wait.Wait()
	close(failures)
	for failure := range failures {
		t.Fatal(failure)
	}
	status := parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Staged) != 160 {
		t.Fatalf("parallel requests left partial staging: %d", len(status.Staged))
	}
}

func TestSourceControlSubmoduleDiscardDoesNotRemoveNestedData(t *testing.T) {
	child := sourceTestRepo(t)
	sourceTestWrite(t, child, "child.txt", "keep child content\n")
	sourceTestGit(t, child, "add", ".")
	sourceTestGit(t, child, "commit", "-qm", "child")
	cwd := sourceTestRepo(t)
	sourceTestWrite(t, cwd, "initial.txt", "initial\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "parent")
	sourceTestGit(t, cwd, "-c", "protocol.file.allow=always", "submodule", "add", child, "deps/lib")
	sourceTestGit(t, cwd, "commit", "-qam", "add submodule")
	nested := filepath.Join(cwd, "deps", "lib")
	sourceTestWrite(t, nested, "child.txt", "uncommitted child edits\n")
	status := parseGitPorcelainStatus(context.Background(), cwd)
	if len(status.Unstaged) != 1 || !status.Unstaged[0].Submodule {
		t.Fatalf("submodule was not identified: %+v", status)
	}
	server := &Server{}
	defer server.Close()
	response := sourceTestRequest(t, server.handleWorkspaceGitDiscard, map[string]any{"cwd": cwd, "path": "deps/lib"})
	if response.Code != 409 {
		t.Fatalf("discard accepted a gitlink directory: %d %s", response.Code, response.Body.String())
	}
	data, err := os.ReadFile(filepath.Join(nested, "child.txt"))
	if err != nil || string(data) != "uncommitted child edits\n" {
		t.Fatalf("discard destroyed child changes: %q %v", data, err)
	}
	response = httptest.NewRecorder()
	server.handleWorkspaceGitFileDiff(response, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "path": {"deps/lib"}}.Encode(), nil))
	sourceTestOK(t, response)
	var diff gitFileDiffResponse
	json.Unmarshal(response.Body.Bytes(), &diff)
	if !strings.Contains(diff.Original, "Subproject commit") || !strings.Contains(diff.Modified, "dirty") {
		t.Fatalf("submodule pointer diff missing: %+v", diff)
	}
}

func TestSourceControlCompareStatsAndBranchHistory(t *testing.T) {
	cwd := sourceTestRepo(t)
	sourceTestWrite(t, cwd, "base.txt", "line1\nline2\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "base commit")
	baseBranch := sourceTestGit(t, cwd, "rev-parse", "--abbrev-ref", "HEAD")

	sourceTestGit(t, cwd, "checkout", "-qb", "feature/sc-stats")
	sourceTestWrite(t, cwd, "base.txt", "line1\nline2-edited\nline3\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "feature commit 1")
	sourceTestWrite(t, cwd, "extra.txt", "a\nb\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "feature commit 2")

	server := &Server{}
	defer server.Close()

	// Compare against base branch should report commits ahead + total additions/deletions.
	rec := httptest.NewRecorder()
	server.handleWorkspaceGitCompare(rec, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "base": {baseBranch}}.Encode(), nil))
	sourceTestOK(t, rec)
	var compare workspaceGitCompare
	if err := json.Unmarshal(rec.Body.Bytes(), &compare); err != nil {
		t.Fatal(err)
	}
	if compare.CommitsAhead != 2 || compare.CommitsBehind != 0 {
		t.Fatalf("expected 2 ahead / 0 behind, got %d / %d", compare.CommitsAhead, compare.CommitsBehind)
	}
	if compare.TotalAdditions < 4 || compare.TotalDeletions != 1 {
		t.Fatalf("unexpected total diff stats: +%d -%d", compare.TotalAdditions, compare.TotalDeletions)
	}

	// History with scope=branch should return only the 2 commits on this branch.
	histRec := httptest.NewRecorder()
	server.handleWorkspaceGitHistory(histRec, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "scope": {"branch"}, "base": {baseBranch}}.Encode(), nil))
	sourceTestOK(t, histRec)
	var hist struct {
		Items      []workspaceGitHistoryCommit `json:"items"`
		BranchOnly bool                        `json:"branch_only"`
	}
	if err := json.Unmarshal(histRec.Body.Bytes(), &hist); err != nil {
		t.Fatal(err)
	}
	if !hist.BranchOnly || len(hist.Items) != 2 {
		t.Fatalf("expected branch_only=true with 2 commits, got branch_only=%v len=%d", hist.BranchOnly, len(hist.Items))
	}

	// Branches endpoint should include committed_at timestamp.
	brRec := httptest.NewRecorder()
	server.handleWorkspaceGitBranches(brRec, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}}.Encode(), nil))
	sourceTestOK(t, brRec)
	var br struct {
		Branches []gitBranchItem `json:"branches"`
	}
	if err := json.Unmarshal(brRec.Body.Bytes(), &br); err != nil {
		t.Fatal(err)
	}
	foundCurrent := false
	for _, item := range br.Branches {
		if item.Current && item.Name == "feature/sc-stats" && item.CommittedAt > 0 {
			foundCurrent = true
		}
	}
	if !foundCurrent {
		t.Fatalf("expected current branch with committed_at > 0, got %+v", br.Branches)
	}
}
