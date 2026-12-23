//go:build !linux

package api

import "os/exec"

func configureUpdateProcess(cmd *exec.Cmd) {}
