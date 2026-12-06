package api

import (
	"net/url"
	"os"
	"path/filepath"
	"testing"
)

func TestResolveTerminalLink(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "My Project")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "ảnh.txt")
	if err := os.WriteFile(file, []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	uriPath := filepath.ToSlash(file)
	if uriPath[0] != '/' {
		uriPath = "/" + uriPath
	}
	uri := (&url.URL{Scheme: "file", Path: uriPath}).String()
	for _, input := range []string{file, filepath.Join("My Project", "ảnh.txt"), uri} {
		got := resolveTerminalLink(root, input)
		if !got.Exists || got.Directory || got.AbsolutePath != file || got.CWD != root || got.RelativePath != "My Project/ảnh.txt" {
			t.Errorf("%q: %+v", input, got)
		}
	}
	got := resolveTerminalLink(root, dir)
	if !got.Exists || !got.Directory {
		t.Errorf("directory: %+v", got)
	}
	outside := resolveTerminalLink(dir, filepath.Join("..", "My Project", "ảnh.txt"))
	if !outside.Exists || outside.RelativePath != "ảnh.txt" {
		t.Errorf("relative: %+v", outside)
	}
	parent := resolveTerminalLink(dir, root)
	if !parent.Exists || filepath.Join(parent.CWD, parent.RelativePath) != root {
		t.Errorf("outside cwd: %+v", parent)
	}
	for _, input := range []string{"", "missing.ts", "https://example.com", "file://evil/share/file", `\\server\share\file`, "//server/share", "bad\x00path", "bad\npath"} {
		if got := resolveTerminalLink(root, input); got.Exists {
			t.Errorf("must reject %q: %+v", input, got)
		}
	}
}
