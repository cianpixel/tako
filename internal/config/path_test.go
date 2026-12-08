package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCanonicalizeMissingLeafThroughSymlinkParent(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "target")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(target, alias); err != nil {
		t.Skipf("directory symlinks unavailable: %v", err)
	}
	want := CanonicalizePath(filepath.Join(target, "missing", "leaf"))
	if got := CanonicalizePath(filepath.Join(alias, "missing", "leaf")); got != want {
		t.Fatalf("missing leaf lost parent identity: %q != %q", got, want)
	}
}
