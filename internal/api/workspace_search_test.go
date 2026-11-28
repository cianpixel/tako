package api

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"
)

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
