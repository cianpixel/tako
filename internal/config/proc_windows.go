//go:build windows

package config

import (
	"os/exec"
	"syscall"
)

const createNoWindowFlag = 0x08000000

// HideWindow configures a background subprocess on Windows so it never flashes
// a visible console window when spawned from a detached daemon or GUI app.
func HideWindow(cmd *exec.Cmd) *exec.Cmd {
	if cmd == nil {
		return nil
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= createNoWindowFlag
	return cmd
}
