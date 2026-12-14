package api

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestLinuxFilesystemKeysPreserveCase(t *testing.T) {
	if filesystemKey("/home/me/Repo") == filesystemKey("/home/me/repo") {
		t.Fatal("distinct Linux directories must not share cache keys")
	}
}

func TestLinuxFileIndexSeparatesCaseSensitiveWorkspaces(t *testing.T) {
	root := t.TempDir()
	upper, lower := filepath.Join(root, "Repo"), filepath.Join(root, "repo")
	for dir, name := range map[string]string{upper: "upper.txt", lower: "lower.txt"} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte("test"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	first := listWorkspaceCandidateFiles(context.Background(), upper, false)
	second := listWorkspaceCandidateFiles(context.Background(), lower, false)
	if len(first) != 1 || first[0] != "upper.txt" || len(second) != 1 || second[0] != "lower.txt" {
		t.Fatalf("case-distinct file indexes: %v and %v", first, second)
	}
}

func TestLinuxDefaultShellIgnoresWindowsDefaults(t *testing.T) {
	for _, shell := range []string{"system", "powershell", "cmd"} {
		if got := compatibleDefaultShell(shell); got != "" {
			t.Errorf("%s = %q, want system shell", shell, got)
		}
	}
	if got := compatibleDefaultShell("zsh"); got != "zsh" {
		t.Fatalf("Linux shell = %q, want zsh", got)
	}
}
