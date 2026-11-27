//go:build !windows

package accounts

import (
	"context"
	"os/exec"
)

func newCodexBatchCommand(ctx context.Context, executable string, args ...string) *exec.Cmd {
	return exec.CommandContext(ctx, executable, args...)
}
