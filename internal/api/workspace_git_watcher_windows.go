//go:build windows

package api

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	gitWatchMaxWorkspaces = 8
	gitWatchIdleTTL       = 5 * time.Minute
	gitWatchDebounce      = 120 * time.Millisecond
	gitWatchMaxBurstDelay = 400 * time.Millisecond
	gitWatchNotifyMask    = windows.FILE_NOTIFY_CHANGE_FILE_NAME |
		windows.FILE_NOTIFY_CHANGE_DIR_NAME |
		windows.FILE_NOTIFY_CHANGE_LAST_WRITE |
		windows.FILE_NOTIFY_CHANGE_SIZE
)

type gitWatchManager struct {
	events   *EventBus
	mu       sync.Mutex
	watchers map[string]*workspaceGitWatcher
	stopOnce sync.Once
	stopCh   chan struct{}
}

type workspaceGitWatcher struct {
	cwd           string
	normKey       string
	events        *EventBus
	cancel        context.CancelFunc
	triggerCh     chan struct{}
	treeTriggerCh chan struct{}

	mu         sync.Mutex
	lastAccess time.Time
	lastJSON   string
	gen        uint64

	treeMu       sync.Mutex
	pendingFull  bool
	pendingDirs  map[string]struct{}
	pendingFiles map[string]struct{}
}

func newGitWatchManager(events *EventBus) *gitWatchManager {
	m := &gitWatchManager{
		events:   events,
		watchers: make(map[string]*workspaceGitWatcher),
		stopCh:   make(chan struct{}),
	}
	go m.reapLoop()
	return m
}

func (m *gitWatchManager) Close() {
	if m == nil {
		return
	}
	m.stopOnce.Do(func() {
		close(m.stopCh)
		m.mu.Lock()
		for k, w := range m.watchers {
			w.cancel()
			delete(m.watchers, k)
		}
		m.mu.Unlock()
	})
}

func (m *gitWatchManager) reapLoop() {
	ticker := time.NewTicker(1 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			cutoff := time.Now().Add(-gitWatchIdleTTL)
			m.mu.Lock()
			for k, w := range m.watchers {
				w.mu.Lock()
				idle := w.lastAccess.Before(cutoff)
				w.mu.Unlock()
				if idle {
					w.cancel()
					delete(m.watchers, k)
				}
			}
			m.mu.Unlock()
		}
	}
}

func normalizeWatchKey(cwd string) string {
	return strings.ToLower(filepath.Clean(cwd))
}

// ReadDirectoryChangesW already covers the complete subtree.
func (m *gitWatchManager) EnsureDirectoryWatching(cwd, rel string) { m.EnsureWatching(cwd, nil) }

func (m *gitWatchManager) EnsureWatching(cwd string, initialStatus *gitStatusResponse) {
	if m == nil || m.events == nil {
		return
	}
	cleanCwd := filepath.Clean(cwd)
	key := normalizeWatchKey(cleanCwd)

	var initialSnap string
	if initialStatus != nil {
		if raw, err := json.Marshal(initialStatus); err == nil {
			initialSnap = string(raw)
		}
	}

	m.mu.Lock()
	if existing, ok := m.watchers[key]; ok {
		existing.mu.Lock()
		existing.lastAccess = time.Now()
		if initialSnap != "" && existing.lastJSON == "" {
			existing.lastJSON = initialSnap
		}
		existing.mu.Unlock()
		m.mu.Unlock()
		return
	}

	// Evict least-recently-used watcher if at capacity.
	if len(m.watchers) >= gitWatchMaxWorkspaces {
		var oldestKey string
		var oldestTime time.Time
		for k, w := range m.watchers {
			w.mu.Lock()
			t := w.lastAccess
			w.mu.Unlock()
			if oldestKey == "" || t.Before(oldestTime) {
				oldestKey = k
				oldestTime = t
			}
		}
		if oldestKey != "" {
			m.watchers[oldestKey].cancel()
			delete(m.watchers, oldestKey)
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	w := &workspaceGitWatcher{
		cwd:           cleanCwd,
		normKey:       key,
		events:        m.events,
		cancel:        cancel,
		triggerCh:     make(chan struct{}, 1),
		treeTriggerCh: make(chan struct{}, 1),
		lastAccess:    time.Now(),
		lastJSON:      initialSnap,
		pendingDirs:   make(map[string]struct{}),
		pendingFiles:  make(map[string]struct{}),
	}
	m.watchers[key] = w
	m.mu.Unlock()

	go w.debounceLoop(ctx)
	go w.treeDebounceLoop(ctx)
	go w.watchDirectoryTree(ctx, cleanCwd, false)

	// If this workspace is a linked Git worktree, `.git` is a file pointing to an external gitdir.
	// Watch both that gitdir (index/HEAD) and its commondir (refs/packed-refs) so all git operations
	// trigger instant refreshes in worktrees as well.
	if extGitDir := resolveExternalGitDir(cleanCwd); extGitDir != "" {
		go w.watchDirectoryTree(ctx, extGitDir, true)
		if commonDir := resolveGitCommonDir(extGitDir); commonDir != "" && !strings.EqualFold(commonDir, extGitDir) {
			go w.watchDirectoryTree(ctx, commonDir, true)
		}
	}
}

// NotifyLocalMutation updates the cached snapshot immediately and pushes the fresh status
// to all connected clients, avoiding redundant duplicate broadcasts when the FS watcher fires.
func (m *gitWatchManager) NotifyLocalMutation(cwd string, status gitStatusResponse) {
	if m == nil || m.events == nil {
		return
	}
	cleanCwd := filepath.Clean(cwd)
	key := normalizeWatchKey(cleanCwd)
	raw, _ := json.Marshal(status)
	snap := string(raw)

	m.mu.Lock()
	w := m.watchers[key]
	m.mu.Unlock()

	if w != nil {
		w.mu.Lock()
		w.lastAccess = time.Now()
		w.lastJSON = snap
		w.gen++
		w.mu.Unlock()
	}

	m.events.Publish("workspace.git.changed", map[string]any{
		"cwd":    cleanCwd,
		"status": status,
	})
}

func (w *workspaceGitWatcher) signalChange() {
	select {
	case w.triggerCh <- struct{}{}:
	default:
	}
}

func (w *workspaceGitWatcher) recordTreeChange(full bool, dirs []string, modifiedFiles []string) {
	if !full && len(dirs) == 0 && len(modifiedFiles) == 0 {
		return
	}
	w.treeMu.Lock()
	if full {
		w.pendingFull = true
	} else {
		for _, d := range dirs {
			if len(w.pendingDirs) < 64 {
				w.pendingDirs[d] = struct{}{}
			} else {
				w.pendingFull = true
				break
			}
		}
	}
	for _, f := range modifiedFiles {
		if len(w.pendingFiles) < 64 {
			w.pendingFiles[f] = struct{}{}
		} else {
			w.pendingFull = true
		}
	}
	w.treeMu.Unlock()

	select {
	case w.treeTriggerCh <- struct{}{}:
	default:
	}
}

func (w *workspaceGitWatcher) treeDebounceLoop(ctx context.Context) {
	var timer *time.Timer
	var timerCh <-chan time.Time
	var firstEventAt time.Time

	flush := func() {
		timer = nil
		timerCh = nil
		firstEventAt = time.Time{}

		w.treeMu.Lock()
		full := w.pendingFull
		w.pendingFull = false
		var dirs []string
		if !full && len(w.pendingDirs) > 0 {
			dirs = make([]string, 0, len(w.pendingDirs))
			for d := range w.pendingDirs {
				dirs = append(dirs, d)
			}
		}
		w.pendingDirs = make(map[string]struct{})
		var modFiles []string
		if len(w.pendingFiles) > 0 {
			modFiles = make([]string, 0, len(w.pendingFiles))
			for f := range w.pendingFiles {
				modFiles = append(modFiles, f)
			}
		}
		w.pendingFiles = make(map[string]struct{})
		w.treeMu.Unlock()

		if !full && len(dirs) == 0 && len(modFiles) == 0 {
			return
		}
		if full {
			invalidateWorkspaceCaches(w.cwd, true)
		} else if len(dirs) > 0 {
			invalidateWorkspaceCaches(w.cwd, false)
			for _, d := range dirs {
				invalidateWorkspaceIgnoreDir(w.cwd, d)
			}
		}
		w.events.Publish("workspace.tree.changed", map[string]any{
			"cwd":            w.cwd,
			"full":           full,
			"dirs":           dirs,
			"modified_files": modFiles,
		})
	}

	for {
		select {
		case <-ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return
		case <-w.treeTriggerCh:
			if firstEventAt.IsZero() {
				firstEventAt = time.Now()
			}
			if time.Since(firstEventAt) >= gitWatchMaxBurstDelay {
				if timer != nil {
					timer.Stop()
				}
				flush()
				continue
			}
			if timer != nil {
				timer.Stop()
			}
			timer = time.NewTimer(100 * time.Millisecond)
			timerCh = timer.C
		case <-timerCh:
			flush()
		}
	}
}

func (w *workspaceGitWatcher) debounceLoop(ctx context.Context) {
	var timer *time.Timer
	var timerCh <-chan time.Time
	var firstEventAt time.Time

	flush := func() {
		timer = nil
		timerCh = nil
		firstEventAt = time.Time{}

		w.mu.Lock()
		startGen := w.gen
		w.mu.Unlock()

		status := parseGitPorcelainStatus(ctx, w.cwd)
		if ctx.Err() != nil {
			return
		}
		raw, err := json.Marshal(status)
		if err != nil {
			return
		}
		snap := string(raw)

		w.mu.Lock()
		// Drop stale flush if a local mutation already published a newer snapshot while we were probing.
		if w.gen != startGen {
			w.mu.Unlock()
			return
		}
		changed := snap != w.lastJSON
		if changed {
			w.lastJSON = snap
		}
		w.mu.Unlock()

		if changed {
			w.events.Publish("workspace.git.changed", map[string]any{
				"cwd":    w.cwd,
				"status": status,
			})
		}
	}

	for {
		select {
		case <-ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return
		case <-w.triggerCh:
			now := time.Now()
			if firstEventAt.IsZero() {
				firstEventAt = now
			}
			if now.Sub(firstEventAt) >= gitWatchMaxBurstDelay {
				if timer != nil {
					timer.Stop()
				}
				flush()
				continue
			}
			if timer != nil {
				timer.Stop()
			}
			timer = time.NewTimer(gitWatchDebounce)
			timerCh = timer.C
		case <-timerCh:
			flush()
		}
	}
}

func (w *workspaceGitWatcher) watchDirectoryTree(ctx context.Context, dir string, isExternalGitDir bool) {
	dirPtr, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return
	}
	handle, err := windows.CreateFile(
		dirPtr,
		windows.FILE_LIST_DIRECTORY,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OVERLAPPED,
		0,
	)
	if err != nil {
		return
	}
	defer windows.CloseHandle(handle)

	eventHandle, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return
	}
	defer windows.CloseHandle(eventHandle)

	// Cancel pending overlapped I/O cleanly when ctx is canceled.
	// Do NOT call SetEvent manually: CancelIoEx makes the kernel complete the IRP and signal
	// ov.HEvent only after the kernel is finished touching buf/ov, preventing use-after-free.
	doneCh := make(chan struct{})
	defer close(doneCh)
	go func() {
		select {
		case <-ctx.Done():
			_ = windows.CancelIoEx(handle, nil)
		case <-doneCh:
		}
	}()

	buf := make([]byte, 64*1024)
	initialized := false
	for {
		if ctx.Err() != nil {
			return
		}
		_ = windows.ResetEvent(eventHandle)
		var ov windows.Overlapped
		ov.HEvent = eventHandle

		err := windows.ReadDirectoryChanges(
			handle,
			&buf[0],
			uint32(len(buf)),
			true, // watchSubtree = true: single handle watches the entire tree recursively!
			gitWatchNotifyMask,
			nil,
			&ov,
			0,
		)
		if err != nil {
			return
		}
		if !initialized && !isExternalGitDir {
			initialized = true
			w.recordTreeChange(true, nil, nil)
		}

		// Wait with GetOverlappedResult(..., wait=true) so the kernel is guaranteed to have
		// completed or canceled the overlapped IRP before buf/ov can ever go out of scope.
		var bytesReturned uint32
		if err := windows.GetOverlappedResult(handle, &ov, &bytesReturned, true); err != nil {
			if ctx.Err() != nil {
				return
			}
			// ERROR_NOTIFY_ENUM_DIR: kernel buffer overflowed during massive burst; trigger a refresh.
			if err == syscall.Errno(1022) {
				w.signalChange()
				w.recordTreeChange(true, nil, nil)
				continue
			}
			return
		}
		if ctx.Err() != nil {
			return
		}

		if bytesReturned == 0 {
			w.signalChange()
			w.recordTreeChange(true, nil, nil)
			continue
		}

		batch := parseNotifyBuffer(buf[:bytesReturned], isExternalGitDir)
		if batch.gitRelevant {
			w.signalChange()
		}
		if batch.treeFull || len(batch.treeDirs) > 0 || len(batch.modifiedFiles) > 0 {
			w.recordTreeChange(batch.treeFull, batch.treeDirs, batch.modifiedFiles)
		}
	}
}

type fsNotifyBatch struct {
	gitRelevant   bool
	treeFull      bool
	treeDirs      []string
	modifiedFiles []string
}

func parentRelDir(relPath string) string {
	idx := strings.LastIndexByte(relPath, '/')
	if idx <= 0 {
		return ""
	}
	return relPath[:idx]
}

func parseNotifyBuffer(buf []byte, isExternalGitDir bool) fsNotifyBatch {
	var batch fsNotifyBatch
	offset := uint32(0)
	for int(offset)+int(unsafe.Offsetof(windows.FileNotifyInformation{}.FileName)) <= len(buf) {
		info := (*windows.FileNotifyInformation)(unsafe.Pointer(&buf[offset]))
		nameBytes := info.FileNameLength
		nameStart := offset + uint32(unsafe.Offsetof(info.FileName))
		if nameBytes > 0 && int(nameStart+nameBytes) <= len(buf) {
			u16 := unsafe.Slice((*uint16)(unsafe.Pointer(&buf[nameStart])), nameBytes/2)
			relPath := strings.TrimPrefix(filepath.ToSlash(windows.UTF16ToString(u16)), "/")
			lower := strings.ToLower(relPath)
			if isExplorerStagingPath(relPath) {
				if info.NextEntryOffset == 0 {
					break
				}
				offset += info.NextEntryOffset
				continue
			}

			if isExternalGitDir {
				if isRelevantGitInternalPath(relPath) {
					batch.gitRelevant = true
					if lower == "head" || lower == "info/exclude" {
						batch.treeFull = true
					}
				}
			} else {
				if !shouldIgnoreGitWatchPath(relPath) {
					batch.gitRelevant = true
				}
				if strings.HasPrefix(lower, ".git/") {
					sub := strings.TrimPrefix(lower, ".git/")
					if sub == "head" || sub == "info/exclude" {
						batch.treeFull = true
					}
				} else if lower != ".git" && !strings.Contains("/"+lower+"/", "/.git/") {
					base := lower
					if idx := strings.LastIndexByte(lower, '/'); idx >= 0 {
						base = lower[idx+1:]
					}
					if base == ".gitignore" {
						batch.treeFull = true
					}
					switch info.Action {
					case windows.FILE_ACTION_ADDED,
						windows.FILE_ACTION_REMOVED,
						windows.FILE_ACTION_RENAMED_OLD_NAME,
						windows.FILE_ACTION_RENAMED_NEW_NAME:
						batch.treeDirs = append(batch.treeDirs, parentRelDir(relPath))
						// Also notify file preview for atomic-save editors (write temp + rename) or deletes.
						batch.modifiedFiles = append(batch.modifiedFiles, relPath)
					case windows.FILE_ACTION_MODIFIED:
						batch.modifiedFiles = append(batch.modifiedFiles, relPath)
					}
				}
			}
		}
		if info.NextEntryOffset == 0 {
			break
		}
		offset += info.NextEntryOffset
	}
	return batch
}

func resolveExternalGitDir(cwd string) string {
	dotGit := filepath.Join(cwd, ".git")
	info, err := os.Stat(dotGit)
	if err != nil || info.IsDir() {
		return ""
	}
	b, err := os.ReadFile(dotGit)
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(string(b))
	if !strings.HasPrefix(strings.ToLower(line), "gitdir:") {
		return ""
	}
	target := strings.TrimSpace(line[len("gitdir:"):])
	if target == "" {
		return ""
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(cwd, target)
	}
	target = filepath.Clean(target)
	if st, err := os.Stat(target); err == nil && st.IsDir() {
		return target
	}
	return ""
}

func resolveGitCommonDir(gitDir string) string {
	b, err := os.ReadFile(filepath.Join(gitDir, "commondir"))
	if err != nil {
		return ""
	}
	rel := strings.TrimSpace(string(b))
	if rel == "" {
		return ""
	}
	target := rel
	if !filepath.IsAbs(target) {
		target = filepath.Join(gitDir, target)
	}
	target = filepath.Clean(target)
	if st, err := os.Stat(target); err == nil && st.IsDir() {
		return target
	}
	return ""
}

func isRelevantGitInternalPath(rel string) bool {
	lower := strings.ToLower(strings.TrimPrefix(filepath.ToSlash(rel), "/"))
	if lower == "" {
		return false
	}
	if strings.HasSuffix(lower, ".lock") {
		return false
	}
	if strings.HasPrefix(lower, "objects/") || strings.HasPrefix(lower, "logs/") {
		return false
	}
	switch lower {
	case "index", "head", "packed-refs", "fetch_head", "merge_head", "rebase_head", "cherry_pick_head", "orig_head", "config", "info/exclude":
		return true
	}
	if strings.HasPrefix(lower, "refs/") {
		return true
	}
	return false
}

func shouldIgnoreGitWatchPath(rel string) bool {
	lower := strings.ToLower(strings.TrimPrefix(filepath.ToSlash(rel), "/"))
	if lower == "" {
		return true
	}
	if lower == ".git" {
		return true
	}
	if strings.HasPrefix(lower, ".git/") {
		return !isRelevantGitInternalPath(strings.TrimPrefix(lower, ".git/"))
	}
	// Ignore heavy build/dependency directories that produce high-frequency noise.
	parts := strings.Split(lower, "/")
	for _, p := range parts {
		switch p {
		case "node_modules", "dist", "build", ".next", ".nuxt", "target", ".venv", "venv", "__pycache__", ".cache", ".turbo", ".vite", ".svelte-kit":
			return true
		}
	}
	return false
}
