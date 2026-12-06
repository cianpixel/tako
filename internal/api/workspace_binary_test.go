package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func TestBinaryDetectionUTF8SampleBoundary(t *testing.T) {
	for _, char := range []string{"é", "ệ", "🙂"} {
		for split := 1; split < len(char); split++ {
			data := append(bytes.Repeat([]byte("a"), 8192-split), []byte(char+"text\n")...)
			if isBinaryBytes(data) {
				t.Fatalf("valid UTF-8 classified as binary: rune=%s split=%d", char, split)
			}
		}
	}
	for _, data := range [][]byte{nil, []byte("ascii\r\n"), []byte("Tiếng Việt �\n")} {
		if isBinaryBytes(data) {
			t.Fatalf("text classified as binary: %q", data)
		}
	}
	for _, data := range [][]byte{{0}, {'a', 0, 'b'}, {0xff, 0xfe}, {'a', 0xe1, 0xbb},
		append(bytes.Repeat([]byte("a"), 8191), 0xff)} {
		if !isBinaryBytes(data) {
			t.Fatalf("binary or invalid UTF-8 accepted as text: %q", data[:min(len(data), 8)])
		}
	}
}

func TestWorkspaceFileUTF8BoundaryAndBinary(t *testing.T) {
	root := t.TempDir()
	srv := &Server{Events: NewEventBus()}
	defer srv.Close()
	text := append(bytes.Repeat([]byte("a"), 8191), []byte("🙂 tiếng Việt\n")...)
	for _, item := range []struct {
		name   string
		data   []byte
		binary bool
	}{
		{"notes.md", text, false}, {"picture.png", []byte{0x89, 'P', 'N', 'G', 0, 0xff}, true},
	} {
		if err := os.WriteFile(filepath.Join(root, item.name), item.data, 0600); err != nil {
			t.Fatal(err)
		}
		q := url.Values{"cwd": {root}, "path": {item.name}}
		rec := httptest.NewRecorder()
		srv.handleWorkspaceFile(rec, httptest.NewRequest(http.MethodGet, "/api/v1/workspace/file?"+q.Encode(), nil))
		var got workspaceFileContent
		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d: %s", rec.Code, rec.Body.String())
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if got.IsBinary != item.binary {
			t.Fatalf("%s binary=%v", item.name, got.IsBinary)
		}
		if !item.binary && got.Content != string(item.data) {
			t.Fatalf("%s content changed", item.name)
		}
	}
}

func TestWorkspaceDiffUTF8SampleBoundary(t *testing.T) {
	root := t.TempDir()
	runAPIGit(t, root, "init", "-b", "main")
	srv := &Server{Events: NewEventBus()}
	defer srv.Close()
	data := append(bytes.Repeat([]byte("a"), 8191), []byte("ệ\n")...)
	if err := os.WriteFile(filepath.Join(root, "notes.md"), data, 0600); err != nil {
		t.Fatal(err)
	}
	q := url.Values{"cwd": {root}, "path": {"notes.md"}, "untracked": {"1"}, "omit_patch": {"1"}}
	rec := httptest.NewRecorder()
	srv.handleWorkspaceGitFileDiff(rec, httptest.NewRequest(http.MethodGet, "/api/v1/workspace/git/file-diff?"+q.Encode(), nil))
	var got gitFileDiffResponse
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.IsBinary || got.Modified != string(data) {
		t.Fatal("valid UTF-8 diff was marked binary or lost content")
	}
}
