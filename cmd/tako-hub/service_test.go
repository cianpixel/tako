package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestHubServiceStatusAndInvalidAction(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("systemd is Linux-specific")
	}
	root := t.TempDir()
	marker := filepath.Join(root, "args")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" > \"$HUB_TEST_MARKER\"\n"
	if err := os.WriteFile(filepath.Join(root, "systemctl"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", root+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HUB_TEST_MARKER", marker)
	if err := hubService([]string{"status"}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(marker)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "status --no-pager tako-hub.service\n" {
		t.Fatalf("unexpected systemctl call: %q", data)
	}
	if err := hubService([]string{"unknown"}); err == nil {
		t.Fatal("accepted unknown action")
	}
}
