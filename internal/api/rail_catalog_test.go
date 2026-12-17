package api

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRailCatalogOnlyReadsBoundedPublicManifests(t *testing.T) {
	root := t.TempDir()
	write := func(path, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(root, "review", "SKILL.md"), "---\nname: Review skill\ndescription: >-\n  Bounded public document\n---\n"+strings.Repeat("x", 40000))
	write(filepath.Join(root, "review", "auth.json"), `{"access_token":"do-not-return"}`)
	write(filepath.Join(root, "plugin", ".codex-plugin", "plugin.json"), `{"name":"Review plugin","description":"Metadata only","version":"1.0","env":{"SECRET":"do-not-return"}}`)
	write(filepath.Join(root, "broken", "plugin.json"), `not json`)
	write(filepath.Join(root, "node_modules", "unsafe", "SKILL.md"), "must not be scanned")
	outside := filepath.Join(t.TempDir(), "SKILL.md")
	write(outside, "must not escape root")
	if err := os.Symlink(outside, filepath.Join(root, "SKILL.md")); err != nil {
		t.Logf("Symlink creation unavailable: %v", err)
	}
	items, truncated := scanRailCatalog("skills", []string{root, root})
	if truncated || len(items) != 1 || items[0].Name != "Review skill" || items[0].Description != "Bounded public document" || !items[0].ContentTruncated || len(items[0].Content) != 32*1024 || strings.Contains(items[0].Content, "do-not-return") {
		t.Fatalf("Unexpected bounded skill catalog: count=%d truncated=%v", len(items), truncated)
	}
	plugins, _ := scanRailCatalog("plugins", []string{root})
	if len(plugins) != 1 || plugins[0].Name != "Review plugin" || plugins[0].Version != "1.0" || plugins[0].Content != "" {
		t.Fatalf("Plugin catalog must expose metadata only: %#v", plugins)
	}
	response := httptest.NewRecorder()
	(&Server{}).handleRailCatalog(response, httptest.NewRequest("GET", "/api/v1/rail/catalog?kind=../../auth.json&root="+root, nil))
	if response.Code != 400 {
		t.Fatalf("Client supplied catalog path was accepted: %d", response.Code)
	}
}
