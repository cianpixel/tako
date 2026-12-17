package storage

import (
	"encoding/json"
	"path/filepath"
	"sync"
	"testing"
)

func TestWorkspaceSleepStatesMergeIndependentUpdates(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var wg sync.WaitGroup
	for _, patch := range []string{`{"a":{"cwd":"/a","sleeping":true}}`, `{"b":{"cwd":"/b","sleeping":true}}`} {
		wg.Add(1)
		go func(patch string) {
			defer wg.Done()
			if _, err := db.MergeWorkspaceSleepStates(json.RawMessage(patch)); err != nil {
				t.Error(err)
			}
		}(patch)
	}
	wg.Wait()
	value, found, err := db.GetSetting("workspace_sleep_states")
	var states map[string]json.RawMessage
	if err != nil || !found || json.Unmarshal(value, &states) != nil || len(states) != 2 {
		t.Fatalf("states=%s found=%v err=%v", value, found, err)
	}
	if _, err := db.MergeWorkspaceSleepStates(json.RawMessage(`{"a":null}`)); err != nil {
		t.Fatal(err)
	}
	value, _, _ = db.GetSetting("workspace_sleep_states")
	if err := json.Unmarshal(value, &states); err != nil {
		t.Fatal(err)
	}
	if _, ok := states["b"]; !ok {
		t.Fatalf("other workspace lost: %s", value)
	}
	if string(value) != `{"b":{"cwd":"/b","sleeping":true}}` {
		t.Fatalf("unexpected states: %s", value)
	}
}
