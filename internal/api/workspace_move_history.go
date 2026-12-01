package api

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

// Moves keep their native filesystem identity and contents. Undo moves the entry
// back, so it preserves subsequent edits and never copies a large directory to Temp.
func moveWorkspaceEntries(ctx context.Context, root *os.Root, changes []workspacePathChange) (remaining []workspacePathChange, err error) {
	for _, change := range changes {
		from, to := filepath.FromSlash(change.From), filepath.FromSlash(change.To)
		if err := checkWorkspaceMutationLinks(root, from); err != nil {
			return nil, err
		}
		if err := checkWorkspaceMutationLinks(root, to); err != nil {
			return nil, err
		}
		if _, err := root.Lstat(from); err != nil {
			return nil, err
		}
		if _, err := root.Lstat(to); err == nil {
			return nil, fs.ErrExist
		} else if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if info, err := root.Stat(filepath.Dir(to)); err != nil || !info.IsDir() {
			return nil, fmt.Errorf("destination folder is unavailable: %s", filepath.Dir(to))
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	completed := []workspacePathChange{}
	for _, change := range changes {
		if err := renameWorkspaceEntry(root, filepath.FromSlash(change.From), filepath.FromSlash(change.To)); err != nil {
			cause := err
			for index := len(completed) - 1; index >= 0; index-- {
				item := completed[index]
				if err := renameWorkspaceEntry(root, filepath.FromSlash(item.To), filepath.FromSlash(item.From)); err != nil {
					remaining = append(remaining, item)
					cause = errors.Join(cause, fmt.Errorf("entry preserved at %s: %w", item.To, err))
				}
			}
			return remaining, cause
		}
		completed = append(completed, change)
	}
	return completed, nil
}

func moveHistoryRecord(action string, changes []workspacePathChange) *workspaceHistoryRecord {
	record := &workspaceHistoryRecord{label: action, action: action, before: map[string]workspaceSnapshot{}, after: map[string]workspaceSnapshot{}, changes: changes}
	for _, change := range changes {
		from, to := filepath.FromSlash(change.From), filepath.FromSlash(change.To)
		record.before[from] = workspaceSnapshot{Exists: true}
		record.before[to] = workspaceSnapshot{}
		record.after[from] = workspaceSnapshot{}
		record.after[to] = workspaceSnapshot{Exists: true}
	}
	return record
}

func (state *workspaceFileOperationState) commit(record *workspaceHistoryRecord) {
	for _, future := range state.future {
		releaseHistory(future)
	}
	state.future = nil
	state.past = append(state.past, record)
	bytes := int64(0)
	size := func(item *workspaceHistoryRecord) int64 {
		total := int64(0)
		for _, set := range []map[string]workspaceSnapshot{item.before, item.after} {
			for _, snapshot := range set {
				total += snapshot.Bytes
			}
		}
		return total
	}
	for _, item := range state.past {
		bytes += size(item)
	}
	for len(state.past) > 1 && (len(state.past) > 50 || bytes > 1<<30) {
		bytes -= size(state.past[0])
		releaseHistory(state.past[0])
		state.past = state.past[1:]
	}
}
