//go:build darwin || dragonfly || freebsd || linux || netbsd || openbsd || solaris

package terminal

import (
	"errors"
	"fmt"
	"syscall"

	pty "github.com/aymanbagabas/go-pty"
)

func startPlatformPTY(shell, command, cwd string, env []string, cols, rows int) (PTYProcess, error) {
	if shell == "" {
		shell = defaultShell()
	}
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 36
	}
	console, err := pty.New()
	if err != nil {
		return nil, err
	}
	if err := console.Resize(cols, rows); err != nil {
		_ = console.Close()
		return nil, err
	}
	var args []string
	if command != "" {
		args = []string{"-c", command}
	}
	cmd := console.Command(shell, args...)
	cmd.Dir, cmd.Env = cwd, env
	if err := cmd.Start(); err != nil {
		_ = console.Close()
		return nil, fmt.Errorf("go-pty.Start: %w", err)
	}
	// The child owns its inherited slave. Keeping the parent's copy open would
	// prevent the output reader from receiving EOF when the child exits.
	_ = console.(pty.UnixPty).Slave().Close()
	return trackPTY(console, cmd, func() error {
		// go-pty starts a new session: terminate its process group, including jobs
		// started by the shell. ESRCH means the group has already exited.
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return nil
		}
		return err
	}, nil), nil
}
