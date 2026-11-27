//go:build windows

package accounts

import (
	"context"
	"os/exec"
	"strings"
	"syscall"
)

// newCodexBatchCommand uses a raw Windows command line because exec.Cmd's normal
// argument quoting escapes quotes for the Microsoft C runtime, while cmd.exe
// interprets those backslashes literally and fails to launch .cmd files.
func newCodexBatchCommand(ctx context.Context, executable string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "cmd.exe")
	cmd.Args = append([]string{"cmd.exe", "/d", "/s", "/c", executable}, args...)
	command := `"` + executable + `"`
	if len(args) > 0 {
		command += " " + strings.Join(args, " ")
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000,
		CmdLine:       `"` + cmd.Path + `" /d /s /c "` + command + `"`,
	}
	return cmd
}
