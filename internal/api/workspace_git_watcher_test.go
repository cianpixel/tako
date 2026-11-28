//go:build windows

package api

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestGitWatchPathFilter(t *testing.T) {
	shouldAllow := []string{
		"main.go",
		"apps/ui/src/App.tsx",
		".git/index",
		".git/HEAD",
		".git/refs/heads/main",
		".git/packed-refs",
		".git/MERGE_HEAD",
	}
	for _, p := range shouldAllow {
		if shouldIgnoreGitWatchPath(p) {
			t.Fatalf("expected %q to be watched, but it was ignored", p)
		}
	}

	shouldIgnore := []string{
		"",
		".git",
		".git/index.lock",
		".git/objects/ab/123456",
		".git/logs/HEAD",
		"node_modules/react/index.js",
		"apps/ui/node_modules/vite/dist/index.js",
		"dist/bundle.js",
		".next/cache/foo",
	}
	for _, p := range shouldIgnore {
		if !shouldIgnoreGitWatchPath(p) {
			t.Fatalf("expected %q to be ignored, but it was watched", p)
		}
	}
}

func TestGitWatchManagerLiveLatency(t *testing.T) {
	dir := t.TempDir()
	ctx := context.Background()
	if _, stderr, err := runGitCommand(ctx, dir, "init"); err != nil {
		t.Fatalf("git init failed: %v (%s)", err, stderr)
	}

	bus := NewEventBus()
	subID, _, ch := bus.Subscribe(0)
	defer bus.Unsubscribe(subID)

	mgr := newGitWatchManager(bus)
	defer mgr.Close()

	mgr.EnsureWatching(dir, nil)
	// Give the Win32 ReadDirectoryChangesW goroutine a brief moment to register its overlapped handle.
	time.Sleep(80 * time.Millisecond)

	nestedDir := filepath.Join(dir, "src", "nested")
	if err := os.MkdirAll(nestedDir, 0o755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}

	start := time.Now()
	if err := os.WriteFile(filepath.Join(nestedDir, "hello.txt"), []byte("line1\nline2\n"), 0o644); err != nil {
		t.Fatalf("write file failed: %v", err)
	}

	deadline := time.After(3 * time.Second)
	var sawGit, sawTree bool
	for {
		select {
		case ev := <-ch:
			if ev.Type == "workspace.tree.changed" {
				if m, ok := ev.Payload.(map[string]any); ok {
					if dirs, ok := m["dirs"].([]string); ok {
						for _, d := range dirs {
							if d == "src/nested" {
								sawTree = true
								t.Logf("Live kernel FS watcher -> workspace.tree.changed latency: %v", time.Since(start))
							}
						}
					}
				}
			}
			if ev.Type == "workspace.git.changed" {
				if m, ok := ev.Payload.(map[string]any); ok {
					if st, ok := m["status"].(gitStatusResponse); ok {
						for _, u := range st.Untracked {
							if u.Path == "src/nested/hello.txt" {
								sawGit = true
								t.Logf("Live kernel FS watcher -> workspace.git.changed latency: %v", time.Since(start))
							}
						}
					}
				}
			}
			if sawGit && sawTree {
				return
			}
		case <-deadline:
			t.Fatalf("timed out waiting for events (sawGit=%v, sawTree=%v) after %v", sawGit, sawTree, time.Since(start))
		}
	}
}
