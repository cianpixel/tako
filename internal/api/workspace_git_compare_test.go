package api

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestSourceControlCompareUnrelatedHistoryKeepsLocalOperations(t *testing.T) {
	cwd := sourceTestRepo(t)
	sourceTestWrite(t, cwd, "base.txt", "original\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "original history")
	original := sourceTestGit(t, cwd, "rev-parse", "HEAD")
	sourceTestGit(t, cwd, "update-ref", "refs/remotes/origin/main", original)
	sourceTestGit(t, cwd, "checkout", "--orphan", "rewritten")
	sourceTestWrite(t, cwd, "base.txt", "rewritten\n")
	sourceTestGit(t, cwd, "add", ".")
	sourceTestGit(t, cwd, "commit", "-qm", "rewritten history")
	sourceTestWrite(t, cwd, "staged.txt", "staged\n")
	sourceTestGit(t, cwd, "add", "staged.txt")
	sourceTestWrite(t, cwd, "base.txt", "local edit\n")
	sourceTestWrite(t, cwd, "notes.txt", "untracked\n")

	server := &Server{}
	defer server.Close()
	for _, base := range []string{"", "origin/main"} {
		rec := httptest.NewRecorder()
		server.handleWorkspaceGitCompare(rec, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "base": {base}}.Encode(), nil))
		sourceTestOK(t, rec)
		var result workspaceGitCompare
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if result.Status != "no-merge-base" || result.BaseRef != "origin/main" || result.HeadOID == "" || result.BaseOID != "" || len(result.Files) != 0 {
			t.Fatalf("unexpected unavailable comparison: %+v", result)
		}
		if !strings.Contains(result.ErrorMessage, "origin/main") || strings.Contains(result.ErrorMessage, "exit status") {
			t.Fatalf("unhelpful comparison message: %q", result.ErrorMessage)
		}
	}

	status := probeWorkspaceGitStatus(context.Background(), cwd)
	if !status.IsGit || status.Error != "" || len(status.Staged) != 1 || len(status.Unstaged) != 1 || len(status.Untracked) != 1 {
		t.Fatalf("local changes were lost: %+v", status)
	}
	diff := httptest.NewRecorder()
	server.handleWorkspaceGitDiff(diff, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "path": {"base.txt"}}.Encode(), nil))
	sourceTestOK(t, diff)
	if !strings.Contains(diff.Body.String(), "local edit") {
		t.Fatalf("local diff is unavailable: %s", diff.Body.String())
	}
	invalid := httptest.NewRecorder()
	server.handleWorkspaceGitCompare(invalid, httptest.NewRequest("GET", "/?"+url.Values{"cwd": {cwd}, "base": {"missing-branch"}}.Encode(), nil))
	if invalid.Code != 400 {
		t.Fatalf("invalid ref was treated as unrelated history: %d %s", invalid.Code, invalid.Body.String())
	}
	commit := sourceTestRequest(t, server.handleWorkspaceGitCommit, workspaceGitRequest{CWD: cwd, Message: "commit local staged change"})
	sourceTestOK(t, commit)
	if got := sourceTestGit(t, cwd, "show", "HEAD:staged.txt"); got != "staged" {
		t.Fatalf("local commit failed: %q", got)
	}

	// After the remote reference catches up, the same comparison becomes ready.
	sourceTestGit(t, cwd, "update-ref", "refs/remotes/origin/main", sourceTestGit(t, cwd, "rev-parse", "HEAD"))
	ready, err := readWorkspaceGitCompare(context.Background(), cwd, "origin/main", "")
	if err != nil || ready.Status != "ready" || ready.ErrorMessage != "" || ready.BaseOID != ready.HeadOID {
		t.Fatalf("comparison did not recover: %+v, %v", ready, err)
	}
}
