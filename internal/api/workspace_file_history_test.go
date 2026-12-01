package api

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWorkspaceHistoryFolderCopyMoveAndConflicts(t *testing.T) {
	directory := t.TempDir()
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := (&Server{}).workspaceFileOperations()
	defer manager.Close()
	if err := root.MkdirAll("src/nested", 0755); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile("src/nested/a.txt", []byte("original"), 0644); err != nil {
		t.Fatal(err)
	}
	apply := func(operation workspaceFileOperation) workspaceMutationResult {
		t.Helper()
		result, err := manager.apply(context.Background(), root, operation)
		if err != nil {
			t.Fatalf("%s: %v", operation.Action, err)
		}
		return result
	}
	assertContent := func(name, want string) {
		t.Helper()
		got, err := root.ReadFile(name)
		if err != nil || string(got) != want {
			t.Fatalf("%s: %q, %v", name, got, err)
		}
	}
	apply(workspaceFileOperation{Action: "duplicate", Path: "src", Target: "copy"})
	assertContent("copy/nested/a.txt", "original")
	apply(workspaceFileOperation{Action: "undo"})
	if _, err := root.Lstat("copy"); !os.IsNotExist(err) {
		t.Fatalf("undo copy: %v", err)
	}
	apply(workspaceFileOperation{Action: "redo"})
	assertContent("copy/nested/a.txt", "original")
	if err := root.WriteFile("copy/nested/a.txt", []byte("external edit"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.apply(context.Background(), root, workspaceFileOperation{Action: "undo"}); err == nil {
		t.Fatal("undo destroyed externally edited data")
	}
	assertContent("copy/nested/a.txt", "external edit")
	if err := root.Mkdir("destination", 0755); err != nil {
		t.Fatal(err)
	}
	result := apply(workspaceFileOperation{Action: "move", Paths: []string{"src", "src/nested/a.txt", "copy"}, Target: "destination"})
	if len(result.Changes) != 2 {
		t.Fatalf("nested selections were not compacted: %+v", result)
	}
	if len(result.History.Undo.Removes) != 0 {
		t.Fatalf("undo move must preserve open editor drafts: %+v", result.History.Undo)
	}
	assertContent("destination/src/nested/a.txt", "original")
	assertContent("destination/copy/nested/a.txt", "external edit")
	apply(workspaceFileOperation{Action: "undo"})
	assertContent("src/nested/a.txt", "original")
	assertContent("copy/nested/a.txt", "external edit")
	apply(workspaceFileOperation{Action: "redo"})
	assertContent("destination/src/nested/a.txt", "original")
}

func TestWorkspaceHistoryPreflightAndIndependentWorkspaces(t *testing.T) {
	manager := (&Server{}).workspaceFileOperations()
	defer manager.Close()
	first := t.TempDir()
	second := t.TempDir()
	a, _ := os.OpenRoot(first)
	defer a.Close()
	b, _ := os.OpenRoot(second)
	defer b.Close()
	for _, name := range []string{"a", "b"} {
		if err := a.WriteFile(name, []byte(name), 0644); err != nil {
			t.Fatal(err)
		}
	}
	a.Mkdir("dest", 0755)
	a.WriteFile("dest/b", []byte("keep"), 0644)
	if _, err := manager.apply(context.Background(), a, workspaceFileOperation{Action: "move", Paths: []string{"a", "b"}, Target: "dest"}); err == nil {
		t.Fatal("accepted existing destination")
	}
	for _, name := range []string{"a", "b", "dest/b"} {
		if _, err := a.Lstat(name); err != nil {
			t.Fatal(err)
		}
	}
	state, _ := manager.state(first)
	state.mu.Lock()
	done := make(chan error, 1)
	go func() {
		_, err := manager.apply(context.Background(), b, workspaceFileOperation{Action: "create_file", Path: "independent"})
		done <- err
	}()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	state.mu.Unlock()
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := manager.apply(canceled, a, workspaceFileOperation{Action: "rename", Path: "a", Target: "renamed"}); err == nil {
		t.Fatal("accepted canceled mutation")
	}
	if _, err := os.Stat(filepath.Join(first, "a")); err != nil {
		t.Fatal(err)
	}
}

func TestWorkspaceHistoryRecycleRoundTrip(t *testing.T) {
	if os.Getenv("TAKO_TEST_SYSTEM_TRASH") != "1" {
		t.Skip("set TAKO_TEST_SYSTEM_TRASH=1 to exercise the native Recycle Bin with owned temporary files")
	}
	directory := t.TempDir()
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := (&Server{}).workspaceFileOperations()
	defer manager.Close()
	if err := root.WriteFile("owned-explorer-test.txt", []byte("recover me"), 0644); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"delete", "undo", "redo", "undo"} {
		if _, err := manager.apply(context.Background(), root, workspaceFileOperation{Action: action, Path: "owned-explorer-test.txt"}); err != nil {
			t.Fatalf("%s: %v", action, err)
		}
		data, err := root.ReadFile("owned-explorer-test.txt")
		if action == "undo" {
			if err != nil || string(data) != "recover me" {
				t.Fatalf("restored %q: %v", data, err)
			}
		} else if !os.IsNotExist(err) {
			t.Fatalf("delete did not remove source: %v", err)
		}
	}
}

func TestWorkspaceCopyConflictKeepsConcurrentDestination(t *testing.T) {
	directory := t.TempDir()
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := (&Server{}).workspaceFileOperations()
	defer manager.Close()
	if err := root.WriteFile("source.bin", make([]byte, 32<<20), 0644); err != nil {
		t.Fatal(err)
	}
	done := make(chan bool, 1)
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		ticker := time.NewTicker(time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				done <- false
				return
			case <-ticker.C:
				entries, _ := os.ReadDir(directory)
				for _, entry := range entries {
					if strings.HasPrefix(entry.Name(), explorerStagingPrefix) {
						file, err := root.OpenFile("copy.bin", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
						if err != nil {
							done <- false
							return
						}
						_, err = file.WriteString("created by another process")
						errClose := file.Close()
						done <- err == nil && errClose == nil
						return
					}
				}
			}
		}
	}()
	_, operationErr := manager.apply(context.Background(), root, workspaceFileOperation{Action: "duplicate", Path: "source.bin", Target: "copy.bin"})
	select {
	case raced := <-done:
		if !raced {
			t.Skip("copy completed before the concurrent destination could be created")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("did not observe the staged copy")
	}
	if operationErr == nil {
		t.Fatal("copy replaced a concurrent destination")
	}
	data, err := root.ReadFile("copy.bin")
	if err != nil || string(data) != "created by another process" {
		t.Fatalf("conflicting copy destroyed external data: %q, %v", data, err)
	}
}

func TestWorkspaceMoveUndoPreservesSubsequentEditsWithoutSnapshots(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := (&Server{}).workspaceFileOperations()
	defer manager.Close()
	if err := root.WriteFile("old.txt", []byte("before"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.apply(context.Background(), root, workspaceFileOperation{Action: "rename", Path: "old.txt", Target: "new.txt"}); err != nil {
		t.Fatal(err)
	}
	state, _ := manager.state(root.Name())
	entries, _ := os.ReadDir(state.storage)
	if len(entries) != 0 {
		t.Fatal("renaming copied file contents into history storage")
	}
	if err := root.WriteFile("new.txt", []byte("edited after moving"), 0644); err != nil {
		t.Fatal(err)
	}
	result, err := manager.apply(context.Background(), root, workspaceFileOperation{Action: "undo"})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Changes) != 1 || result.Changes[0].Deleted || result.Changes[0].To != "old.txt" {
		t.Fatalf("undo move must retarget open tabs: %+v", result.Changes)
	}
	data, err := root.ReadFile("old.txt")
	if err != nil || string(data) != "edited after moving" {
		t.Fatalf("undo move lost edits: %q %v", data, err)
	}
}
