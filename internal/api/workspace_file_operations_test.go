package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestWorkspaceFileOperationsPreserveExistingData(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	apply := func(action, path, target string) {
		t.Helper()
		if err := applyWorkspaceFileOperation(root, workspaceFileOperation{Action: action, Path: path, Target: target}); err != nil {
			t.Fatal(err)
		}
	}
	apply("create_folder", "src", "")
	apply("create_file", "src/original.txt", "")
	if err := root.WriteFile("src/original.txt", []byte("keep this content"), 0o644); err != nil {
		t.Fatal(err)
	}
	apply("duplicate", "src/original.txt", "src/copy.txt")
	apply("rename", "src/copy.txt", "src/renamed.txt")
	for _, action := range []string{"create_file", "duplicate", "rename"} {
		op := workspaceFileOperation{Action: action, Path: "src/renamed.txt", Target: "src/original.txt"}
		if !errors.Is(applyWorkspaceFileOperation(root, op), fs.ErrExist) {
			t.Fatalf("%s must reject overwriting an existing file", action)
		}
	}
	for _, name := range []string{"src/original.txt", "src/renamed.txt"} {
		content, err := root.ReadFile(name)
		if err != nil || string(content) != "keep this content" {
			t.Fatalf("existing data changed: %s, %q, %v", name, content, err)
		}
	}
	apply("rename", "src", "renamed-folder")
	apply("delete", "renamed-folder", "")
	if _, err := root.Stat("renamed-folder"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("folder was not removed: %v", err)
	}
}

func TestWorkspaceFileOperationsRejectUnsafePaths(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, name := range []string{"", ".", "../outside", "/outside", `C:\outside`, `.git/config`, `.git./config`, `.git /index`, `src/.git/index`, `src/../../outside`, `NUL:stream`} {
		for _, action := range []string{"create_file", "create_folder", "delete", "rename", "duplicate"} {
			if err := applyWorkspaceFileOperation(root, workspaceFileOperation{Action: action, Path: name, Target: "safe.txt"}); err == nil {
				t.Fatalf("%s accepted unsafe source %q", action, name)
			}
		}
		for _, action := range []string{"rename", "duplicate"} {
			if err := applyWorkspaceFileOperation(root, workspaceFileOperation{Action: action, Path: "safe.txt", Target: name}); err == nil {
				t.Fatalf("%s accepted unsafe destination %q", action, name)
			}
		}
	}
}

func TestWorkspaceFileOperationEndpointPublishesChange(t *testing.T) {
	dir := t.TempDir()
	bus := NewEventBus()
	id, _, events := bus.Subscribe(0)
	defer bus.Unsubscribe(id)
	server := &Server{Events: bus}
	defer server.Close()
	operation := workspaceFileOperation{CWD: dir, Action: "create_file", Path: "new.txt"}
	payload, err := json.Marshal(operation)
	if err != nil {
		t.Fatal(err)
	}
	request := func() *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		server.handleWorkspaceFileOperation(recorder, httptest.NewRequest("POST", "/api/v1/workspace/file-operation", bytes.NewReader(payload)))
		return recorder
	}
	if response := request(); response.Code != 200 {
		t.Fatalf("create failed: %d %s", response.Code, response.Body.String())
	}
	select {
	case event := <-events:
		change, ok := event.Payload.(map[string]any)
		dirs, _ := change["dirs"].([]string)
		if !ok || event.Type != "workspace.tree.changed" || change["cwd"] != dir || len(dirs) != 1 || dirs[0] != "" {
			t.Fatalf("unexpected change event: %+v", event)
		}
	default:
		t.Fatal("successful file creation did not publish a tree change")
	}
	if err := os.WriteFile(filepath.Join(dir, "new.txt"), []byte("keep existing data"), 0o644); err != nil {
		t.Fatal(err)
	}
	if response := request(); response.Code != 409 {
		t.Fatalf("expected conflict, got %d", response.Code)
	}
	data, err := os.ReadFile(filepath.Join(dir, "new.txt"))
	if err != nil || string(data) != "keep existing data" {
		t.Fatalf("conflicting creation modified data: %q, %v", data, err)
	}
}

func TestWorkspaceFileOperationsRejectSymlinkEscape(t *testing.T) {
	dir, outside := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "keep.txt"), []byte("outside data"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, action := range []string{"create_file", "create_folder", "delete", "rename", "duplicate"} {
		if err := applyWorkspaceFileOperation(root, workspaceFileOperation{Action: action, Path: "link/keep.txt", Target: "copy.txt"}); err == nil {
			t.Fatalf("%s followed an outside symlink", action)
		}
	}
	content, err := os.ReadFile(filepath.Join(outside, "keep.txt"))
	if err != nil || string(content) != "outside data" {
		t.Fatalf("outside file changed: %q, %v", content, err)
	}
}
