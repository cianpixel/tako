//go:build !windows

package api

import (
	"context"
	"encoding/json"
	"github.com/fsnotify/fsnotify"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type gitWatchManager struct {
	mu       sync.Mutex
	events   *EventBus
	watchers map[string]*portableWorkspaceWatcher
	closed   bool
}
type portableWorkspaceWatcher struct {
	watcher    *fsnotify.Watcher
	cancel     context.CancelFunc
	lastAccess time.Time
	lastJSON   string
	mu         sync.Mutex
}

func newGitWatchManager(events *EventBus) *gitWatchManager {
	return &gitWatchManager{events: events, watchers: make(map[string]*portableWorkspaceWatcher)}
}
func (m *gitWatchManager) Close() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	for key, watcher := range m.watchers {
		watcher.cancel()
		delete(m.watchers, key)
	}
}
func (m *gitWatchManager) EnsureWatching(cwd string, initial *gitStatusResponse) {
	if m == nil || m.events == nil {
		return
	}
	cwd = filepath.Clean(cwd)
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	if existing := m.watchers[cwd]; existing != nil {
		existing.lastAccess = time.Now()
		return
	}
	if len(m.watchers) >= 8 {
		var oldest string
		var timestamp time.Time
		for key, item := range m.watchers {
			if oldest == "" || item.lastAccess.Before(timestamp) {
				oldest = key
				timestamp = item.lastAccess
			}
		}
		m.watchers[oldest].cancel()
		delete(m.watchers, oldest)
	}
	native, err := fsnotify.NewWatcher()
	if err != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	item := &portableWorkspaceWatcher{watcher: native, cancel: cancel, lastAccess: time.Now()}
	if initial != nil {
		raw, _ := json.Marshal(initial)
		item.lastJSON = string(raw)
	}
	m.watchers[cwd] = item
	go m.run(ctx, cwd, item)
}
func (m *gitWatchManager) EnsureDirectoryWatching(cwd, rel string) {
	if m == nil {
		return
	}
	m.EnsureWatching(cwd, nil)
	m.mu.Lock()
	defer m.mu.Unlock()
	if item := m.watchers[filepath.Clean(cwd)]; item != nil {
		_, path, err := resolveSafeWorkspacePath(cwd, rel)
		if err == nil {
			_ = item.watcher.Add(path)
		}
	}
}
func (m *gitWatchManager) NotifyLocalMutation(cwd string, status gitStatusResponse) {
	if m == nil {
		return
	}
	m.EnsureWatching(cwd, &status)
	m.mu.Lock()
	item := m.watchers[filepath.Clean(cwd)]
	m.mu.Unlock()
	if item != nil {
		raw, _ := json.Marshal(status)
		item.mu.Lock()
		item.lastJSON = string(raw)
		item.mu.Unlock()
	}
	if m.events != nil {
		m.events.Publish("workspace.git.changed", map[string]any{"cwd": cwd, "status": status})
	}
}
func (m *gitWatchManager) run(ctx context.Context, cwd string, item *portableWorkspaceWatcher) {
	defer item.watcher.Close()
	addTree := func(root string) {
		_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
			if ctx.Err() != nil {
				return fs.SkipAll
			}
			if err != nil {
				return nil
			}
			if !entry.IsDir() {
				return nil
			}
			if path != cwd {
				if _, skip := defaultSkipSearchDirs[entry.Name()]; skip || strings.HasPrefix(entry.Name(), explorerStagingPrefix) {
					return fs.SkipDir
				}
			}
			_ = item.watcher.Add(path)
			return nil
		})
	}
	addTree(cwd)
	gitDir := filepath.Join(cwd, ".git")
	if info, err := os.Stat(gitDir); err == nil && !info.IsDir() {
		if data, e := os.ReadFile(gitDir); e == nil {
			value := strings.TrimSpace(strings.TrimPrefix(string(data), "gitdir:"))
			if !filepath.IsAbs(value) {
				value = filepath.Join(cwd, value)
			}
			gitDir = value
		}
	}
	for _, path := range []string{gitDir, filepath.Join(gitDir, "refs"), filepath.Join(gitDir, "refs", "heads"), filepath.Join(gitDir, "info")} {
		_ = item.watcher.Add(path)
	}
	dirs := map[string]bool{}
	files := map[string]bool{}
	full := true
	gitDirty := true
	first := time.Time{}
	tick := time.NewTicker(120 * time.Millisecond)
	defer tick.Stop()
	idle := time.NewTicker(time.Minute)
	defer idle.Stop()
	flush := func() {
		if !full && len(dirs) == 0 && len(files) == 0 && !gitDirty {
			return
		}
		invalidateWorkspaceCaches(cwd, full)
		outDirs := []string{}
		outFiles := []string{}
		for path := range dirs {
			outDirs = append(outDirs, path)
			invalidateWorkspaceIgnoreDir(cwd, path)
		}
		for path := range files {
			outFiles = append(outFiles, path)
		}
		m.events.Publish("workspace.tree.changed", map[string]any{"cwd": cwd, "full": full, "dirs": outDirs, "modified_files": outFiles})
		dirs = map[string]bool{}
		files = map[string]bool{}
		full = false
		first = time.Time{}
		if gitDirty {
			probe, cancel := context.WithTimeout(ctx, 8*time.Second)
			status := parseGitPorcelainStatus(probe, cwd)
			cancel()
			raw, _ := json.Marshal(status)
			item.mu.Lock()
			changed := item.lastJSON != string(raw)
			item.lastJSON = string(raw)
			item.mu.Unlock()
			if changed {
				m.events.Publish("workspace.git.changed", map[string]any{"cwd": cwd, "status": status})
			}
			gitDirty = false
		}
	}
	flush()
	for {
		select {
		case <-ctx.Done():
			return
		case <-idle.C:
			m.mu.Lock()
			if time.Since(item.lastAccess) > 5*time.Minute && m.watchers[cwd] == item {
				delete(m.watchers, cwd)
				item.cancel()
			}
			m.mu.Unlock()
		case event, ok := <-item.watcher.Events:
			if !ok {
				return
			}
			rel, err := filepath.Rel(cwd, event.Name)
			if err != nil || !filepath.IsLocal(rel) {
				gitDirty = true
				continue
			}
			rel = filepath.ToSlash(rel)
			if isExplorerStagingPath(rel) {
				continue
			}
			if first.IsZero() {
				first = time.Now()
			}
			gitDirty = true
			if rel == ".git" || strings.HasPrefix(rel, ".git/") {
				full = true
				continue
			}
			files[rel] = true
			if event.Has(fsnotify.Create) || event.Has(fsnotify.Remove) || event.Has(fsnotify.Rename) {
				directory := filepath.ToSlash(filepath.Dir(rel))
				if directory == "." {
					directory = ""
				}
				dirs[directory] = true
				if event.Has(fsnotify.Create) {
					if info, err := os.Stat(event.Name); err == nil && info.IsDir() {
						addTree(event.Name)
					}
				}
			}
			if filepath.Base(rel) == ".gitignore" {
				full = true
			}
			if len(files) > 4096 {
				full = true
				files = map[string]bool{}
			}
			if time.Since(first) >= 400*time.Millisecond {
				flush()
			}
		case _, ok := <-item.watcher.Errors:
			if !ok {
				return
			}
			full = true
			gitDirty = true
		case <-tick.C:
			flush()
		}
	}
}
