//go:build windows

package api

import (
	"context"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"time"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

func TestTreeWatcherHandlesShortAndIgnoredPaths(t *testing.T) {
	for _, name := range []string{"a", "dist/output.js", "src/node_modules/pkg/a.js"} {
		encoded := utf16.Encode([]rune(name))
		buf := make([]byte, 12+len(encoded)*2)
		binary.LittleEndian.PutUint32(buf[4:], windows.FILE_ACTION_ADDED)
		binary.LittleEndian.PutUint32(buf[8:], uint32(len(encoded)*2))
		for i, value := range encoded {
			binary.LittleEndian.PutUint16(buf[12+i*2:], value)
		}
		batch := parseNotifyBuffer(buf, false)
		if len(batch.modifiedFiles) != 1 || batch.modifiedFiles[0] != name || len(batch.treeDirs) != 1 {
			t.Fatalf("file tree missed %q: %+v", name, batch)
		}
	}
}

func TestTreeWatcherPublishesDuringContinuousWrites(t *testing.T) {
	bus := NewEventBus()
	id, _, events := bus.Subscribe(0)
	defer bus.Unsubscribe(id)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	watcher := &workspaceGitWatcher{cwd: t.TempDir(), events: bus, treeTriggerCh: make(chan struct{}, 1), pendingDirs: map[string]struct{}{}, pendingFiles: map[string]struct{}{}}
	go watcher.treeDebounceLoop(ctx)
	go func() {
		ticker := time.NewTicker(25 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				watcher.recordTreeChange(false, []string{"src"}, []string{"src/stream.log"})
			}
		}
	}()
	select {
	case event := <-events:
		if event.Type != "workspace.tree.changed" {
			t.Fatalf("unexpected event: %s", event.Type)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("continuous writes starved file tree updates")
	}
}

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
	// The startup catch-up is published after the kernel watch is armed.
	ready := time.After(3 * time.Second)
watchReady:
	for {
		select {
		case event := <-ch:
			if event.Type == "workspace.tree.changed" {
				break watchReady
			}
		case <-ready:
			t.Fatal("filesystem watch did not become ready")
		}
	}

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
