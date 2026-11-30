//go:build !windows && !darwin && !dragonfly && !freebsd && !linux && !netbsd && !openbsd && !solaris

package terminal

import "fmt"

func startPlatformPTY(shell, command, cwd string, env []string, cols, rows int) (PTYProcess, error) {
	return nil, fmt.Errorf("PTY is unsupported on this platform")
}
