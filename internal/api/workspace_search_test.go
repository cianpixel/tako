package api

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"
)

func TestRunNativeGoSearch_NoMatchesReturnsEmptyArray(t *testing.T) {
	for _, name := range []string{"empty workspace", "no matching content", "excluded files"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			if name != "empty workspace" {
				if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("hello world\n"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			query := "missing"
			var excludes []string
			if name == "excluded files" {
				query = "hello"
				excludes = []string{"*.txt"}
			}
			res := runNativeGoSearch(context.Background(), dir, query, nil, false, nil, excludes, 100, 50, time.Now())
			if res.TotalFiles != 0 || res.TotalMatches != 0 || res.Truncated {
				t.Fatalf("expected no results, got %+v", res)
			}
			payload, err := json.Marshal(res)
			if err != nil {
				t.Fatal(err)
			}
			var decoded map[string]json.RawMessage
			if err := json.Unmarshal(payload, &decoded); err != nil {
				t.Fatal(err)
			}
			if string(decoded["files"]) != "[]" {
				t.Fatalf("expected files: [], got %s", payload)
			}
		})
	}
}

func TestRunNativeGoSearch_FindsMatchesWithFilters(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "node_modules", "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(dir, "src", "app.ts"), []byte("const a = localStorage.getItem('k');\nconst b = LOCALSTORAGE.setItem('x', '1');\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "src", "notes.md"), []byte("uses localStorage for state\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "node_modules", "pkg", "index.js"), []byte("localStorage\n"), 0o644)

	// Case-insensitive literal search should skip node_modules and find 3 matches in 2 files.
	res := runNativeGoSearch(context.Background(), dir, "localStorage", nil, false, nil, nil, 100, 50, time.Now())
	if res.TotalFiles != 2 || res.TotalMatches != 3 {
		t.Fatalf("expected 2 files / 3 matches, got %d files / %d matches: %+v", res.TotalFiles, res.TotalMatches, res.Files)
	}

	// Include glob *.ts + case-sensitive should find only 1 match in src/app.ts.
	resCS := runNativeGoSearch(context.Background(), dir, "localStorage", nil, true, []string{"*.ts"}, nil, 100, 50, time.Now())
	if resCS.TotalFiles != 1 || resCS.TotalMatches != 1 {
		t.Fatalf("expected 1 file / 1 match, got %d files / %d matches", resCS.TotalFiles, resCS.TotalMatches)
	}

	// Whole word regex check
	re := regexp.MustCompile(`\blocalStorage\b`)
	resWW := runNativeGoSearch(context.Background(), dir, "localStorage", re, true, nil, []string{"*.md"}, 100, 50, time.Now())
	if resWW.TotalFiles != 1 || resWW.TotalMatches != 1 {
		t.Fatalf("expected 1 file / 1 match with exclude *.md, got %d files / %d matches", resWW.TotalFiles, resWW.TotalMatches)
	}
}

func TestBytesContainsFoldASCII(t *testing.T) {
	if !bytesContainsFoldASCII([]byte("Hello LocalStorage World"), []byte("localstorage")) {
		t.Fatal("expected ASCII fold match")
	}
	if bytesContainsFoldASCII([]byte("Hello World"), []byte("localstorage")) {
		t.Fatal("expected ASCII fold mismatch")
	}
	if !bytesContainsFoldASCII([]byte("Tiếng Việt"), []byte("việt")) {
		t.Fatal("expected non-ASCII query to pass through to Unicode scanner")
	}
}
