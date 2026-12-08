package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestCanonicalizeShortPathWithMissingLeaf(t *testing.T) {
	parent := filepath.Join(t.TempDir(), "Long worktree parent directory")
	if err := os.MkdirAll(parent, 0700); err != nil {
		t.Fatal(err)
	}
	longParent, err := filepath.EvalSymlinks(parent)
	if err != nil {
		t.Fatal(err)
	}
	input, err := windows.UTF16PtrFromString(parent)
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]uint16, 32768)
	n, err := windows.GetShortPathName(input, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 || n >= uint32(len(buf)) {
		t.Fatalf("short path: %d %v", n, err)
	}
	shortParent := windows.UTF16ToString(buf[:n])
	if strings.EqualFold(shortParent, longParent) {
		t.Skip("8.3 aliases are disabled on this volume")
	}
	want := CanonicalizePath(filepath.Join(longParent, "checkout", "nested"))
	shortLeaf := filepath.Join(shortParent, "checkout", "nested")
	if got := CanonicalizePath(shortLeaf); got != want {
		t.Fatalf("missing leaf identity: %q != %q", got, want)
	}
	if err := os.MkdirAll(shortLeaf, 0700); err != nil {
		t.Fatal(err)
	}
	if got := CanonicalizePath(shortLeaf); got != want {
		t.Fatalf("identity changed after creation: %q != %q", got, want)
	}
	if err := os.Rename(filepath.Join(longParent, "checkout"), filepath.Join(longParent, "saved-checkout")); err != nil {
		t.Fatal(err)
	}
	if got := CanonicalizePath(shortLeaf); got != want {
		t.Fatalf("identity changed after checkout disappeared: %q != %q", got, want)
	}
}
