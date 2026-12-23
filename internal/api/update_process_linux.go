package api

import (
	"os/exec"
	"syscall"
)

func configureUpdateProcess(cmd *exec.Cmd) {
	// Updates must outlive the daemon and the terminal session that launched it.
	// systemd-managed daemons additionally use a separate transient service.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}
