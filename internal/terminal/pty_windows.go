//go:build windows

package terminal

import (
	"context"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/tako-dev/tako/internal/conpty"
	"golang.org/x/sys/windows"
)

type PTYProcess interface {
	io.ReadWriteCloser
	Resize(cols, rows int) error
	Pid() int
	Wait() (int, error)
}

type windowsPTY struct {
	cpty    *conpty.ConPty
	closeMu sync.Mutex
	closed  bool
	job     windows.Handle
}

func resolveShellCommand(shell string, command string) string {
	sh := strings.ToLower(strings.TrimSpace(shell))
	if sh == "" {
		if _, err := exec.LookPath("pwsh.exe"); err == nil {
			sh = "pwsh"
		} else {
			sh = "powershell"
		}
	}

	switch sh {
	case "cmd", "cmd.exe":
		if command != "" {
			return fmt.Sprintf(`cmd.exe /K "chcp 65001>nul & %s"`, command)
		}
		return `cmd.exe /K "chcp 65001>nul"`
	case "pwsh", "pwsh.exe":
		utf8Init := `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`
		exe := "pwsh.exe"
		if _, err := exec.LookPath("pwsh.exe"); err != nil {
			exe = "powershell.exe"
		}
		if command != "" {
			return fmt.Sprintf(`%s -NoLogo -NoExit -Command "%s; %s"`, exe, utf8Init, escapePSDoubleQuoted(command))
		}
		return fmt.Sprintf(`%s -NoLogo -NoExit -Command "%s"`, exe, utf8Init)
	default:
		utf8Init := `[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`
		if command != "" {
			return fmt.Sprintf(`powershell.exe -NoLogo -NoExit -Command "%s; %s"`, utf8Init, escapePSDoubleQuoted(command))
		}
		return fmt.Sprintf(`powershell.exe -NoLogo -NoExit -Command "%s"`, utf8Init)
	}
}

func escapePSDoubleQuoted(s string) string {
	return strings.ReplaceAll(s, `"`, `\"`)
}

func startPlatformPTY(shell, command, cwd string, env []string, cols, rows int) (PTYProcess, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 36
	}
	cmdLine := resolveShellCommand(shell, command)
	opts := []conpty.ConPtyOption{
		conpty.ConPtyDimensions(cols, rows),
	}
	if cwd != "" {
		opts = append(opts, conpty.ConPtyWorkDir(cwd))
	}
	if len(env) > 0 {
		opts = append(opts, conpty.ConPtyEnv(env))
	}

	cpty, err := conpty.Start(cmdLine, opts...)
	if err != nil {
		return nil, fmt.Errorf("conpty.Start: %w", err)
	}

	job, err := attachKillOnCloseJob(uint32(cpty.Pid()))
	if err != nil {
		// Still keep PTY running if job attach fails under nested job restrictions,
		// but log/record gracefully.
		job = 0
	}
	return &windowsPTY{cpty: cpty, job: job}, nil
}

func attachKillOnCloseJob(pid uint32) (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	)
	if err != nil {
		windows.CloseHandle(job)
		return 0, err
	}
	proc, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		windows.CloseHandle(job)
		return 0, err
	}
	defer windows.CloseHandle(proc)
	if err := windows.AssignProcessToJobObject(job, proc); err != nil {
		windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func (w *windowsPTY) Read(p []byte) (int, error) {
	return w.cpty.Read(p)
}

func (w *windowsPTY) Write(p []byte) (int, error) {
	return w.cpty.Write(p)
}

func (w *windowsPTY) Resize(cols, rows int) error {
	return w.cpty.Resize(cols, rows)
}

func (w *windowsPTY) Pid() int {
	return w.cpty.Pid()
}

func (w *windowsPTY) Wait() (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	code, err := w.cpty.Wait(ctx)
	return int(code), err
}

func (w *windowsPTY) Close() error {
	w.closeMu.Lock()
	if w.closed {
		w.closeMu.Unlock()
		return nil
	}
	w.closed = true
	job := w.job
	w.job = 0
	w.closeMu.Unlock()

	if job != 0 {
		_ = windows.CloseHandle(job)
	}
	return w.cpty.Close()
}
