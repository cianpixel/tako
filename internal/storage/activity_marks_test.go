package storage

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
)

func TestMergeActivityMarksKeepsConcurrentUpdates(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "state.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var wg sync.WaitGroup
	errors := make(chan error, 20)
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := db.MergeActivityMarks(json.RawMessage(fmt.Sprintf(`{"terminal:%d":{"read":true}}`, i)))
			errors <- err
		}(i)
	}
	wg.Wait()
	close(errors)
	for err := range errors {
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err = db.MergeActivityMarks(json.RawMessage(`{"terminal:0":{"cleared":true}}`)); err != nil {
		t.Fatal(err)
	}
	raw, _, err := db.GetSetting("activity_marks")
	if err != nil {
		t.Fatal(err)
	}
	var marks map[string]map[string]bool
	if err = json.Unmarshal(raw, &marks); err != nil {
		t.Fatal(err)
	}
	if len(marks) != 20 || !marks["terminal:0"]["read"] || !marks["terminal:0"]["cleared"] {
		t.Fatalf("lost concurrent updates: %s", raw)
	}
}
