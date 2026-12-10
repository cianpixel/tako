package api

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

type workspacePathChange struct {
	From    string `json:"from"`
	To      string `json:"to,omitempty"`
	Deleted bool   `json:"deleted,omitempty"`
}

type workspaceHistoryEntry struct {
	Label   string                `json:"label"`
	Paths   []string              `json:"paths"`
	Removes []string              `json:"removes"`
	Changes []workspacePathChange `json:"changes"`
}

type workspaceHistorySummary struct {
	Undo *workspaceHistoryEntry `json:"undo"`
	Redo *workspaceHistoryEntry `json:"redo"`
}

type workspaceMutationResult struct {
	OK            bool                    `json:"ok"`
	Path          string                  `json:"path,omitempty"`
	Target        string                  `json:"target,omitempty"`
	Changes       []workspacePathChange   `json:"changes"`
	Directories   []string                `json:"dirs"`
	History       workspaceHistorySummary `json:"history"`
	ModifiedFiles []string                `json:"modified_files,omitempty"`
}

type workspaceHistoryRecord struct {
	label         string
	action        string
	before, after map[string]workspaceSnapshot
	changes       []workspacePathChange
}

type workspaceFileOperationState struct {
	mu           sync.Mutex
	past, future []*workspaceHistoryRecord
	storage      string
}

type workspaceFileOperationManager struct {
	mu            sync.Mutex
	states        map[string]*workspaceFileOperationState
	stageSnapshot func(context.Context, *os.Root, string, workspaceSnapshot) (string, error)
}

func (s *Server) workspaceFileOperations() *workspaceFileOperationManager {
	s.fileOpsInit.Do(func() {
		s.fileOps = &workspaceFileOperationManager{states: make(map[string]*workspaceFileOperationState)}
	})
	return s.fileOps
}

func (m *workspaceFileOperationManager) state(cwd string) (*workspaceFileOperationState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key := filepath.Clean(cwd)
	if filepath.Separator == '\\' {
		key = strings.ToLower(key)
	}
	if state := m.states[key]; state != nil {
		return state, nil
	}
	directory, err := os.MkdirTemp("", "tako-explorer-history-")
	if err != nil {
		return nil, err
	}
	state := &workspaceFileOperationState{storage: directory}
	m.states[key] = state
	return state, nil
}

func (m *workspaceFileOperationManager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, state := range m.states {
		state.mu.Lock()
		_ = os.RemoveAll(state.storage)
		state.mu.Unlock()
	}
	m.states = make(map[string]*workspaceFileOperationState)
}

func historyDescription(record *workspaceHistoryRecord, undo bool) *workspaceHistoryEntry {
	if record == nil {
		return nil
	}
	before, after := record.before, record.after
	changes := append([]workspacePathChange(nil), record.changes...)
	if undo {
		before, after = after, before
		changes = nil
		for _, change := range record.changes {
			if change.To != "" {
				changes = append(changes, workspacePathChange{From: change.To, To: change.From})
			}
		}
	}
	entry := &workspaceHistoryEntry{Label: record.label, Paths: []string{}, Removes: []string{}, Changes: changes}
	for name := range before {
		entry.Paths = append(entry.Paths, filepath.ToSlash(name))
		moved := false
		for _, change := range changes {
			if change.To != "" && change.From == filepath.ToSlash(name) {
				moved = true
				break
			}
		}
		if !after[name].Exists && !moved {
			entry.Removes = append(entry.Removes, filepath.ToSlash(name))
		}
	}
	sort.Strings(entry.Paths)
	sort.Strings(entry.Removes)
	return entry
}

func (state *workspaceFileOperationState) summary() workspaceHistorySummary {
	var result workspaceHistorySummary
	if len(state.past) > 0 {
		result.Undo = historyDescription(state.past[len(state.past)-1], true)
	}
	if len(state.future) > 0 {
		result.Redo = historyDescription(state.future[len(state.future)-1], false)
	}
	return result
}

func releaseHistory(record *workspaceHistoryRecord) {
	paths := make(map[string]bool)
	for _, states := range []map[string]workspaceSnapshot{record.before, record.after} {
		for _, snapshot := range states {
			if snapshot.Archive != "" {
				paths[snapshot.Archive] = true
			}
		}
	}
	for name := range paths {
		_ = os.Remove(name)
	}
}

func compactWorkspacePaths(paths []string) ([]string, error) {
	names := make([]string, 0, len(paths))
	for _, name := range paths {
		clean, err := workspaceMutationPath(name)
		if err != nil {
			return nil, err
		}
		names = append(names, clean)
	}
	sort.Slice(names, func(i, j int) bool { return len(names[i]) < len(names[j]) })
	result := make([]string, 0, len(names))
	for _, name := range names {
		redundant := false
		for _, parent := range result {
			if name == parent || strings.HasPrefix(name, parent+string(filepath.Separator)) {
				redundant = true
				break
			}
		}
		if !redundant {
			result = append(result, name)
		}
	}
	return result, nil
}

func mutationDirectories(changes []workspacePathChange, touched map[string]workspaceSnapshot) []string {
	dirs := make(map[string]bool)
	for name := range touched {
		parent := filepath.ToSlash(filepath.Dir(name))
		if parent == "." {
			parent = ""
		}
		dirs[parent] = true
	}
	for _, change := range changes {
		if change.To != "" {
			parent := filepath.ToSlash(filepath.Dir(change.To))
			if parent == "." {
				parent = ""
			}
			dirs[parent] = true
		}
	}
	result := make([]string, 0, len(dirs))
	for name := range dirs {
		result = append(result, name)
	}
	sort.Strings(result)
	return result
}

func (m *workspaceFileOperationManager) apply(ctx context.Context, root *os.Root, operation workspaceFileOperation) (workspaceMutationResult, error) {
	unlock := lockWorkspaceGit(root.Name())
	defer unlock()
	state, err := m.state(root.Name())
	if err != nil {
		return workspaceMutationResult{}, err
	}
	state.mu.Lock()
	defer state.mu.Unlock()
	if operation.Action == "undo" || operation.Action == "redo" {
		return state.replay(ctx, root, operation.Action == "undo")
	}
	paths := operation.Paths
	if len(paths) == 0 {
		paths = []string{operation.Path}
	}
	paths, err = compactWorkspacePaths(paths)
	if err != nil || len(paths) == 0 {
		return workspaceMutationResult{}, errors.Join(err, errors.New("select at least one entry"))
	}
	if len(paths) > 1000 {
		return workspaceMutationResult{}, errors.New("select at most 1000 entries per operation")
	}
	record := &workspaceHistoryRecord{label: operation.Action, action: operation.Action, before: make(map[string]workspaceSnapshot), after: make(map[string]workspaceSnapshot)}
	keep := false
	defer func() {
		if !keep {
			releaseHistory(record)
		}
	}()
	sourceRoot := root
	if operation.SourceCWD != "" && filepath.Clean(operation.SourceCWD) != filepath.Clean(root.Name()) {
		if operation.Action != "copy" {
			return workspaceMutationResult{}, errors.New("moving between workspaces is not supported; copy the selection instead")
		}
		abs, _, err := resolveSafeWorkspacePath(operation.SourceCWD, "")
		if err != nil {
			return workspaceMutationResult{}, err
		}
		sourceRoot, err = os.OpenRoot(abs)
		if err != nil {
			return workspaceMutationResult{}, err
		}
		defer sourceRoot.Close()
	}
	type step struct{ action, source, target string }
	steps := make([]step, 0, len(paths))
	for _, source := range paths {
		if err := checkWorkspaceMutationLinks(sourceRoot, source); err != nil {
			return workspaceMutationResult{}, err
		}
		action := operation.Action
		target := operation.Target
		switch action {
		case "move", "copy":
			target = filepath.Join(operation.Target, filepath.Base(source))
		case "rename", "duplicate":
			if len(paths) != 1 {
				return workspaceMutationResult{}, errors.New("rename and duplicate require one entry")
			}
		case "create_file", "create_folder", "delete":
		default:
			return workspaceMutationResult{}, fmt.Errorf("unsupported operation: %s", action)
		}
		if target != "" {
			target, err = workspaceMutationPath(filepath.ToSlash(target))
			if err != nil {
				return workspaceMutationResult{}, err
			}
			if sourceRoot == root && (target == source || strings.HasPrefix(target, source+string(filepath.Separator))) {
				return workspaceMutationResult{}, errors.New("an entry cannot be moved or copied into itself")
			}
			if err := checkWorkspaceMutationLinks(root, target); err != nil {
				return workspaceMutationResult{}, err
			}
			if _, err := root.Lstat(target); err == nil {
				return workspaceMutationResult{}, fs.ErrExist
			} else if !errors.Is(err, fs.ErrNotExist) {
				return workspaceMutationResult{}, err
			}
		}
		if action == "create_file" || action == "create_folder" {
			target = source
		}
		if action == "delete" || action == "rename" || action == "move" {
			record.before[source] = workspaceSnapshot{}
			record.after[source] = workspaceSnapshot{}
		}
		if target != "" {
			record.before[target] = workspaceSnapshot{}
			record.after[target] = workspaceSnapshot{}
		}
		steps = append(steps, step{action, source, target})
	}
	if operation.Action == "move" || operation.Action == "rename" {
		changes := make([]workspacePathChange, 0, len(steps))
		for _, step := range steps {
			changes = append(changes, workspacePathChange{From: filepath.ToSlash(step.source), To: filepath.ToSlash(step.target)})
		}
		moved, err := moveWorkspaceEntries(ctx, root, changes)
		if err != nil {
			if len(moved) > 0 {
				state.commit(moveHistoryRecord(operation.Action, moved))
			}
			return workspaceMutationResult{}, err
		}
		record := moveHistoryRecord(operation.Action, moved)
		state.commit(record)
		return workspaceMutationResult{OK: true, Path: operation.Path, Target: operation.Target, Changes: moved, Directories: mutationDirectories(moved, record.before), History: state.summary()}, nil
	}
	// Snapshot all affected entries before any mutation; a failure leaves the workspace intact.
	for name := range record.before {
		snapshot, err := snapshotWorkspacePath(ctx, root, name, state.storage)
		if err != nil {
			return workspaceMutationResult{}, err
		}
		record.before[name] = snapshot
		record.after[name] = snapshot
	}
	if err := ctx.Err(); err != nil {
		return workspaceMutationResult{}, err
	}
	// Once mutation begins, finish or roll back even if the browser disconnects.
	ctx = context.WithoutCancel(ctx)
	completed := make(map[string]workspaceSnapshot)
	originals := make(map[string]workspaceSnapshot)
	for _, step := range steps {
		if err := ctx.Err(); err != nil {
			return workspaceMutationResult{}, err
		}
		switch step.action {
		case "create_file", "create_folder":
			err = applyWorkspaceFileOperation(root, workspaceFileOperation{Action: step.action, Path: step.source})
		case "rename", "move":
			err = renameWorkspaceEntry(root, step.source, step.target)
			if err == nil {
				record.changes = append(record.changes, workspacePathChange{From: filepath.ToSlash(step.source), To: filepath.ToSlash(step.target)})
			}
		case "copy", "duplicate":
			var snapshot workspaceSnapshot
			snapshot, err = snapshotWorkspacePath(ctx, sourceRoot, step.source, state.storage)
			if err == nil && !snapshot.Exists {
				err = fs.ErrNotExist
			}
			if err == nil {
				var staged string
				stage := m.stageSnapshot
				if stage == nil {
					stage = stageWorkspaceSnapshot
				}
				staged, err = stage(ctx, root, step.target, snapshot)
				if err == nil {
					err = renameWorkspaceEntry(root, staged, step.target)
					if err != nil {
						_ = root.RemoveAll(staged)
					}
				}
			}
			if snapshot.Archive != "" {
				_ = os.Remove(snapshot.Archive)
			}
		case "delete":
			if operation.Permanent {
				err = root.RemoveAll(step.source)
			} else {
				err = recycleWorkspaceEntry(root, step.source)
			}
			if err == nil {
				record.changes = append(record.changes, workspacePathChange{From: filepath.ToSlash(step.source), Deleted: true})
			}
		}
		if err != nil {
			// Roll back only entries this transaction actually changed. A conflicting
			// destination may belong to another process and must never be removed.
			if rollbackErr := restoreWorkspaceStates(context.Background(), root, completed, originals); rollbackErr != nil {
				state.past = append(state.past, record)
				keep = true
				err = errors.Join(err, rollbackErr)
			}
			return workspaceMutationResult{}, err
		}
		affected := []string{}
		if step.action == "move" || step.action == "rename" || step.action == "delete" {
			affected = append(affected, step.source)
		}
		if step.target != "" {
			affected = append(affected, step.target)
		}
		for _, name := range affected {
			snapshot, captureErr := snapshotWorkspacePath(ctx, root, name, state.storage)
			if captureErr != nil {
				// Retain the before-images for recovery rather than discarding data
				// when an external permission change makes the result unreadable.
				state.past = append(state.past, record)
				keep = true
				return workspaceMutationResult{}, fmt.Errorf("operation completed but history capture failed; recovery snapshots retained in %s: %w", state.storage, captureErr)
			}
			record.after[name] = snapshot
			completed[name] = snapshot
			originals[name] = record.before[name]
		}
	}
	if !operation.Permanent {
		state.commit(record)
		keep = true
	} else {
		for _, item := range append(state.past, state.future...) {
			releaseHistory(item)
		}
		state.past = nil
		state.future = nil
	}
	return workspaceMutationResult{OK: true, Path: operation.Path, Target: operation.Target, Changes: record.changes, Directories: mutationDirectories(record.changes, record.before), History: state.summary()}, nil
}

func (state *workspaceFileOperationState) replay(ctx context.Context, root *os.Root, undo bool) (workspaceMutationResult, error) {
	stack := state.future
	if undo {
		stack = state.past
	}
	if len(stack) == 0 {
		return workspaceMutationResult{}, errors.New("there is no operation to undo or redo")
	}
	record := stack[len(stack)-1]
	expected, desired := record.before, record.after
	if undo {
		expected, desired = desired, expected
	}
	if record.action == "move" || record.action == "rename" {
		changes := historyDescription(record, undo).Changes
		if _, err := moveWorkspaceEntries(ctx, root, changes); err != nil {
			return workspaceMutationResult{}, err
		}
	} else if !undo && record.action == "delete" {
		// Redo uses the system trash too; it must not silently become a permanent delete.
		for name, snapshot := range expected {
			live, err := snapshotWorkspacePath(ctx, root, name, "")
			if err != nil {
				return workspaceMutationResult{}, err
			}
			if !snapshotsEqual(live, snapshot) {
				return workspaceMutationResult{}, fmt.Errorf("%s changed since this operation; redo was cancelled", name)
			}
		}
		completed := make(map[string]workspaceSnapshot)
		restore := make(map[string]workspaceSnapshot)
		for name := range expected {
			if err := recycleWorkspaceEntry(root, name); err != nil {
				rollback := restoreWorkspaceStates(context.WithoutCancel(ctx), root, completed, restore)
				return workspaceMutationResult{}, errors.Join(err, rollback)
			}
			completed[name] = workspaceSnapshot{}
			restore[name] = expected[name]
		}
	} else if err := restoreWorkspaceStates(ctx, root, expected, desired); err != nil {
		return workspaceMutationResult{}, err
	}
	entry := historyDescription(record, undo)
	if undo {
		state.past = state.past[:len(state.past)-1]
		state.future = append(state.future, record)
	} else {
		state.future = state.future[:len(state.future)-1]
		state.past = append(state.past, record)
	}
	changes := entry.Changes
	for _, name := range entry.Removes {
		changes = append(changes, workspacePathChange{From: name, Deleted: true})
	}
	modified := []string{}
	for name := range desired {
		modified = append(modified, filepath.ToSlash(name))
	}
	return workspaceMutationResult{OK: true, Changes: changes, Directories: mutationDirectories(changes, desired), History: state.summary(), ModifiedFiles: modified}, nil
}

func (s *Server) publishWorkspaceMutation(cwd string, result workspaceMutationResult) {
	invalidateWorkspaceCaches(cwd, false)
	for _, directory := range result.Directories {
		invalidateWorkspaceIgnoreDir(cwd, directory)
	}
	if s.Events != nil {
		s.Events.Publish("workspace.tree.changed", map[string]any{"cwd": cwd, "dirs": result.Directories, "history": result.History, "changes": result.Changes, "modified_files": result.ModifiedFiles})
	}
}

func (s *Server) handleWorkspaceHistory(w http.ResponseWriter, r *http.Request) {
	root, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	state, err := s.workspaceFileOperations().state(root)
	if err != nil {
		writeErr(w, 500, "HISTORY_FAILED", err.Error())
		return
	}
	state.mu.Lock()
	result := state.summary()
	state.mu.Unlock()
	writeJSON(w, 200, result)
}

func (s *Server) handleWorkspaceWatch(w http.ResponseWriter, r *http.Request) {
	root, _, err := resolveSafeWorkspacePath(r.URL.Query().Get("cwd"), "")
	if err != nil {
		writeErr(w, 400, "INVALID_PATH", err.Error())
		return
	}
	s.gitWatcher.EnsureWatching(root, nil)
	writeJSON(w, 200, map[string]any{"ok": true, "lease_ms": 180000})
}
