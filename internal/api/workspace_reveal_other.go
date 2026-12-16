//go:build !windows

package api

import (
	"os/exec"
	"path/filepath"
	"runtime"
)

func revealWorkspaceEntry(target string) error {
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		cmd = exec.Command("open", "-R", target)
	} else {
		cmd = exec.Command("xdg-open", filepath.Dir(target))
	}
	return cmd.Start()
}
