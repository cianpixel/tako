//go:build windows

package terminal

import (
	"fmt"
	"os/exec"
	"strings"
	"syscall"
	"unsafe"

	pty "github.com/aymanbagabas/go-pty"
	"github.com/cianpixel/tako/internal/conptyruntime"
	"golang.org/x/sys/windows"
)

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
	dllPath, err := conptyruntime.DLLPath()
	if err != nil {
		return nil, fmt.Errorf("prepare ConPTY runtime: %w", err)
	}
	var console pty.Pty
	if dllPath == "" {
		console, err = pty.New()
	} else {
		console, err = pty.NewWithConPTYDLL(dllPath)
	}
	if err != nil {
		return nil, fmt.Errorf("go-pty.New: %w", err)
	}
	if err := console.Resize(cols, rows); err != nil {
		_ = console.Close()
		return nil, err
	}
	executable, _, _ := strings.Cut(cmdLine, " ")
	executable, err = exec.LookPath(executable)
	if err != nil {
		_ = console.Close()
		return nil, err
	}
	cmd := console.Command(executable)
	cmd.Dir, cmd.Env = cwd, env
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: cmdLine, HideWindow: true}
	if err := cmd.Start(); err != nil {
		_ = console.Close()
		return nil, fmt.Errorf("go-pty.Start: %w", err)
	}
	job, err := attachKillOnCloseJob(uint32(cmd.Process.Pid))
	if err != nil {
		// Preserve startup under nested job restrictions; at least kill the shell.
		job = 0
	}
	if err := conptyruntime.Release(console.Fd()); err != nil {
		if job != 0 {
			_ = windows.CloseHandle(job)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = console.Close()
		return nil, err
	}
	var afterExit func()
	if !conptyruntime.Bundled {
		afterExit = func() {
			_ = console.(interface{ CloseConsole() error }).CloseConsole()
		}
	}
	return trackPTY(console, cmd, func() error {
		if job != 0 {
			return windows.CloseHandle(job)
		}
		return cmd.Process.Kill()
	}, afterExit), nil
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
