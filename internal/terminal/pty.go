package terminal

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"syscall"

	pty "github.com/aymanbagabas/go-pty"
)

type PTYProcess interface {
	io.ReadWriteCloser
	Resize(cols, rows int) error
	Pid() int
	Wait() (int, error)
}

func defaultShell() string {
	if runtime.GOOS == "windows" {
		return "powershell"
	}
	if shell := strings.TrimSpace(os.Getenv("SHELL")); shell != "" {
		return shell
	}
	return "/bin/sh"
}

type commandPTY struct {
	pty.Pty
	cmd       *pty.Cmd
	done      chan struct{}
	exitCode  int
	waitErr   error
	closeTree func() error
	closeOnce sync.Once
	closeErr  error
}

func trackPTY(console pty.Pty, cmd *pty.Cmd, closeTree func() error, afterExit func()) *commandPTY {
	p := &commandPTY{Pty: console, cmd: cmd, done: make(chan struct{}), exitCode: -1, closeTree: closeTree}
	// Reap independently of the output reader. Bundled ConPTY releases its host
	// reference after spawning; inbox ConPTY shuts down its host after exit while
	// keeping the output pipe open to drain. Unix closes the parent's slave.
	go func() {
		p.waitErr = cmd.Wait()
		if cmd.ProcessState != nil {
			p.exitCode = cmd.ProcessState.ExitCode()
		}
		var exitErr *exec.ExitError
		if errors.As(p.waitErr, &exitErr) {
			p.waitErr = nil // Nonzero exit is represented by exitCode.
		}
		if afterExit != nil {
			afterExit()
		}
		close(p.done)
	}()
	return p
}

func (p *commandPTY) Pid() int { return p.cmd.Process.Pid }

func (p *commandPTY) Read(data []byte) (int, error) {
	n, err := p.Pty.Read(data)
	// Linux reports EIO on a PTY master after the final slave closes. Expose
	// that normal end of stream as EOF, just like ConPTY and macOS do.
	if runtime.GOOS == "linux" && errors.Is(err, syscall.EIO) {
		err = io.EOF
	}
	return n, err
}

func (p *commandPTY) Wait() (int, error) {
	<-p.done
	return p.exitCode, p.waitErr
}

func (p *commandPTY) Close() error {
	p.closeOnce.Do(func() {
		if p.closeTree != nil {
			p.closeErr = p.closeTree()
			if errors.Is(p.closeErr, os.ErrProcessDone) {
				p.closeErr = nil
			}
		}
		closeErr := p.Pty.Close()
		if errors.Is(closeErr, os.ErrClosed) {
			closeErr = nil // Unix's parent slave has already been closed.
		}
		p.closeErr = errors.Join(p.closeErr, closeErr)
	})
	return p.closeErr
}
