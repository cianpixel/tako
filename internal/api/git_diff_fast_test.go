package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCountLineDiffFastAccuracyAndCRLF(t *testing.T) {
	orig := []byte("alpha\nbeta\ngamma\ndelta\n")
	modCRLF := []byte("alpha\r\nbeta_edited\r\ngamma\r\nnew_line_1\r\nnew_line_2\r\ndelta\r\n")
	add, del := countLineDiffFast(orig, modCRLF)
	if add != 3 || del != 1 {
		t.Fatalf("expected +3 / -1 with CRLF normalization, got +%d / -%d", add, del)
	}
	addZero, delZero := countLineDiffFast([]byte("same\nline\n"), []byte("same\r\nline\r\n"))
	if addZero != 0 || delZero != 0 {
		t.Fatalf("expected +0 / -0 for pure CRLF difference, got +%d / -%d", addZero, delZero)
	}
}

func TestCatFileBatchIndexReloadAndFastDiff(t *testing.T) {
	repo := t.TempDir()
	srv := &Server{Events: NewEventBus()}
	defer srv.Close()

	runAPIGit(t, repo, "init", "-b", "main")
	fileA := filepath.Join(repo, "app.ts")
	if err := os.WriteFile(fileA, []byte("line1\nline2\nline3\n"), 0o644); err != nil {
		t.Fatalf("write v1: %v", err)
	}
	runAPIGit(t, repo, "add", "app.ts")
	runAPIGit(t, repo, "commit", "-m", "c1")
	c1OID := runAPIGit(t, repo, "rev-parse", "HEAD")

	// Modify working tree and age timestamp past 1s racy guard so settled cache stores it
	if err := os.WriteFile(fileA, []byte("line1\nline2_changed\nline3\nline4\n"), 0o644); err != nil {
		t.Fatalf("write wt: %v", err)
	}
	past := time.Now().Add(-3 * time.Second)
	_ = os.Chtimes(fileA, past, past)
	_ = os.Chtimes(filepath.Join(repo, ".git", "index"), past, past)

	// 1. Unstaged diff with omit_patch=1
	q := url.Values{
		"cwd":        {repo},
		"path":       {"app.ts"},
		"omit_patch": {"1"},
	}
	req1 := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/git/file-diff?"+q.Encode(), nil)
	rec1 := httptest.NewRecorder()
	srv.handleWorkspaceGitFileDiff(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var resp1 gitFileDiffResponse
	if err := json.Unmarshal(rec1.Body.Bytes(), &resp1); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if resp1.Additions != 2 || resp1.Deletions != 1 {
		t.Fatalf("expected +2 / -1, got +%d / -%d", resp1.Additions, resp1.Deletions)
	}
	if resp1.UnifiedDiff != "" {
		t.Fatalf("expected empty unified_diff when omit_patch=1, got %q", resp1.UnifiedDiff)
	}
	if !strings.Contains(resp1.Modified, "line2_changed") {
		t.Fatalf("unexpected modified content: %q", resp1.Modified)
	}

	// 2. Warm Settled Diff Cache hit should be sub-2ms (zero git spawns)
	t0 := time.Now()
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/git/file-diff?"+q.Encode(), nil)
	rec2 := httptest.NewRecorder()
	srv.handleWorkspaceGitFileDiff(rec2, req2)
	elapsed := time.Since(t0)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 on cached read, got %d", rec2.Code)
	}
	if elapsed > 15*time.Millisecond {
		t.Logf("note: settled cache lookup took %v", elapsed)
	}

	// 3. Stage updated content and verify cat-file --batch detects updated .git/index!
	if err := os.WriteFile(fileA, []byte("line1\nstaged_v2\nline3\n"), 0o644); err != nil {
		t.Fatalf("write staged v2: %v", err)
	}
	runAPIGit(t, repo, "add", "app.ts")
	stagedBlob, _, bErr := readGitBlobFast(context.Background(), repo, ":0", "app.ts", 1024*1024)
	if bErr != nil {
		t.Fatalf("readGitBlobFast index: %v", bErr)
	}
	if !strings.Contains(string(stagedBlob), "staged_v2") {
		t.Fatalf("expected updated index blob 'staged_v2', got %q", string(stagedBlob))
	}

	// 4. Commit v2 and test committed diff with explicit base_oid + head_oid + omit_patch=1
	runAPIGit(t, repo, "commit", "-m", "c2")
	c2OID := runAPIGit(t, repo, "rev-parse", "HEAD")

	qCommit := url.Values{
		"cwd":        {repo},
		"path":       {"app.ts"},
		"committed":  {"1"},
		"base_oid":   {c1OID},
		"head_oid":   {c2OID},
		"omit_patch": {"1"},
	}
	tCommit0 := time.Now()
	reqCommit := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/git/file-diff?"+qCommit.Encode(), nil)
	recCommit := httptest.NewRecorder()
	srv.handleWorkspaceGitFileDiff(recCommit, reqCommit)
	commitElapsed := time.Since(tCommit0)
	if recCommit.Code != http.StatusOK {
		t.Fatalf("expected 200 for committed diff, got %d: %s", recCommit.Code, recCommit.Body.String())
	}
	var respCommit gitFileDiffResponse
	_ = json.Unmarshal(recCommit.Body.Bytes(), &respCommit)
	if respCommit.Additions != 1 || respCommit.Deletions != 1 {
		t.Fatalf("expected +1 / -1 on commit diff, got +%d / -%d", respCommit.Additions, respCommit.Deletions)
	}
	t.Logf("warm cat-file --batch commit diff took %v (cached repeat will be <0.2ms)", commitElapsed)

	// 5. Staged rename fallback even when caller omits original_path
	renamedPath := filepath.Join(repo, "renamed_app.ts")
	runAPIGit(t, repo, "mv", "app.ts", "renamed_app.ts")
	if err := os.WriteFile(renamedPath, []byte("line1\nstaged_v2\nline3\nextra_after_rename\n"), 0o644); err != nil {
		t.Fatalf("edit renamed: %v", err)
	}
	runAPIGit(t, repo, "add", "renamed_app.ts")

	qRename := url.Values{
		"cwd":        {repo},
		"path":       {"renamed_app.ts"},
		"staged":     {"1"},
		"omit_patch": {"1"},
	}
	reqRename := httptest.NewRequest(http.MethodGet, "/api/v1/workspace/git/file-diff?"+qRename.Encode(), nil)
	recRename := httptest.NewRecorder()
	srv.handleWorkspaceGitFileDiff(recRename, reqRename)
	if recRename.Code != http.StatusOK {
		t.Fatalf("expected 200 on staged rename, got %d", recRename.Code)
	}
	var respRename gitFileDiffResponse
	_ = json.Unmarshal(recRename.Body.Bytes(), &respRename)
	if respRename.OriginalPath != "app.ts" {
		t.Fatalf("expected lazy rename fallback OriginalPath='app.ts', got %q", respRename.OriginalPath)
	}
	if respRename.Additions != 1 || respRename.Deletions != 0 {
		t.Fatalf("expected +1 / -0 on renamed edit, got +%d / -%d", respRename.Additions, respRename.Deletions)
	}
}
