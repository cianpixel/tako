package accounts

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
)

// Keep history, databases, and conflict copies even when a prior merge was incomplete.
func keepCodexHistory(name string) bool {
	lower := strings.ToLower(name)
	switch lower {
	case "history.jsonl", "sessions", "archived_sessions", ".orca-history-cleanup.json", ".orca-set-aside-rollouts", ".orca-pre-share-db", ".tako-pre-share-db", ".tako-unshare-pending":
		return true
	}
	return strings.HasSuffix(lower, ".sqlite") || strings.HasSuffix(lower, ".sqlite-wal") || strings.HasSuffix(lower, ".sqlite-shm") || strings.HasSuffix(lower, ".orca-profile-merge") || strings.HasSuffix(lower, ".tako-profile-merge")
}

type stagedCodexRemoval struct {
	home, dir string
	names     []string
}

func stageCodexRemoval(home string) (*stagedCodexRemoval, error) {
	entries, err := os.ReadDir(home)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	stage := &stagedCodexRemoval{home: home, dir: filepath.Join(home, ".tako-remove-"+uuid.NewString())}
	if err = os.Mkdir(stage.dir, 0700); err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if keepCodexHistory(entry.Name()) {
			continue
		}
		if err = os.Rename(filepath.Join(home, entry.Name()), filepath.Join(stage.dir, entry.Name())); err != nil {
			if restoreErr := stage.restore(); restoreErr != nil {
				return nil, fmt.Errorf("stage Codex removal: %v; restore: %w", err, restoreErr)
			}
			return nil, err
		}
		stage.names = append(stage.names, entry.Name())
	}
	return stage, nil
}

func (stage *stagedCodexRemoval) restore() error {
	if stage == nil {
		return nil
	}
	var first error
	for _, name := range stage.names {
		if err := os.Rename(filepath.Join(stage.dir, name), filepath.Join(stage.home, name)); err != nil && first == nil {
			first = err
		}
	}
	if first == nil {
		first = os.Remove(stage.dir)
	}
	return first
}

func (stage *stagedCodexRemoval) remove() error {
	if stage == nil {
		return nil
	}
	return os.RemoveAll(stage.dir)
}
