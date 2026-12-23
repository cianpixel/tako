package takocli

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/daemon"
)

type daemonRestartPlan struct {
	PID     int      `json:"pid"`
	Service bool     `json:"service"`
	Args    []string `json:"args,omitempty"`
}

// planUpdateRestart captures the existing startup mode before replacing the binary.
func planUpdateRestart() (func(string) error, error) {
	if runtime.GOOS != "linux" {
		return nil, nil
	}
	info, _, err := apiCall("GET", "/api/v1/health", nil)
	if err != nil {
		return nil, nil
	}
	servicePID, serviceErr := runUserSystemctl("show", takoServiceName, "--property=MainPID", "--value")
	if serviceErr == nil {
		pid, _ := strconv.Atoi(strings.TrimSpace(servicePID))
		if pid == info.PID && pid > 0 {
			return func(executable string) error {
				return startRestartHelper(executable, daemonRestartPlan{PID: info.PID, Service: true})
			}, nil
		}
		if pid > 0 {
			return nil, fmt.Errorf("a Tako service and a separate daemon are both running; stop one before updating")
		}
	}
	data, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", info.PID))
	if err != nil {
		return nil, fmt.Errorf("cannot inspect running daemon: %w", err)
	}
	args := strings.Split(strings.TrimRight(string(data), "\x00"), "\x00")
	if len(args) < 2 || !validRestartArgs(args[1:]) {
		return nil, fmt.Errorf("cannot safely restart the running daemon automatically; stop it before updating")
	}
	return func(executable string) error {
		return startRestartHelper(executable, daemonRestartPlan{PID: info.PID, Args: args[1:]})
	}, nil
}

func validRestartArgs(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "serve":
		return len(args) == 1 || args[1] != "service"
	case "daemon":
		return len(args) >= 2 && args[1] == "start"
	case "--daemon-child":
		return len(args) == 1
	}
	return false
}

// Start the helper before stopping anything. A terminal hosted by this daemon is
// killed during shutdown, including its foreground CLI and process group. Setsid
// isolates the helper from that group; systemd-run additionally isolates it from
// the service cgroup, which systemctl restart terminates in its entirety.
func startRestartHelper(executable string, plan daemonRestartPlan) error {
	paths, err := config.DefaultPaths()
	if err != nil {
		return err
	}
	logPath := filepath.Join(paths.DataDir, "update-restart.log")
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return fmt.Errorf("cannot open restart log: %w", err)
	}
	defer logFile.Close()
	cmd, err := restartHelperCommand(executable, plan, logPath)
	if err != nil {
		return err
	}
	configureDetachedDaemon(cmd)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	fmt.Printf("Restarting Tako; active terminals will stop. Restart log: %s\n", logPath)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not start independent restart helper: %w", err)
	}
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("restart failed; check %s: %w", logPath, err)
	}
	fmt.Println("Tako daemon restarted.")
	return nil
}

func restartHelperCommand(executable string, plan daemonRestartPlan, logPath string) (*exec.Cmd, error) {
	data, err := json.Marshal(plan)
	if err != nil {
		return nil, err
	}
	args := []string{"--internal-restart", string(data)}
	if !plan.Service {
		return exec.Command(executable, args...), nil
	}
	serviceArgs := []string{"--user", "--wait", "--collect", "--unit", fmt.Sprintf("tako-restart-%d-%d", plan.PID, time.Now().UnixNano()),
		"--property=StandardOutput=append:" + logPath, "--property=StandardError=append:" + logPath}
	for _, key := range []string{"HOME", "PATH", "TAKO_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"} {
		if value, ok := os.LookupEnv(key); ok {
			serviceArgs = append(serviceArgs, "--setenv="+key+"="+value)
		}
	}
	serviceArgs = append(serviceArgs, "--", executable)
	return exec.Command("systemd-run", append(serviceArgs, args...)...), nil
}

func runRestartHelper(payload string) error {
	if runtime.GOOS != "linux" {
		return fmt.Errorf("restart helper requires Linux")
	}
	var plan daemonRestartPlan
	if err := json.Unmarshal([]byte(payload), &plan); err != nil {
		return err
	}
	if plan.PID <= 0 || (!plan.Service && !validRestartArgs(plan.Args)) {
		return fmt.Errorf("invalid restart plan")
	}
	info, _, err := apiCall("GET", "/api/v1/health", nil)
	if err != nil || info.PID != plan.PID {
		return fmt.Errorf("daemon changed before restart; refusing to stop another instance")
	}
	if plan.Service {
		if _, err := runUserSystemctl("restart", takoServiceName); err != nil {
			return fmt.Errorf("service restart failed: %w", err)
		}
		return waitForUpdatedDaemon(plan.PID)
	}
	if _, _, err := apiCall("POST", "/api/v1/daemon/stop", nil); err != nil {
		return fmt.Errorf("could not stop daemon: %w", err)
	}
	if err := waitForDaemonShutdown(30 * time.Second); err != nil {
		return fmt.Errorf("daemon did not stop: %w", err)
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	paths, err := config.DefaultPaths()
	if err != nil {
		return err
	}
	logFile, err := os.OpenFile(filepath.Join(paths.DataDir, "cli-daemon.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	cmd := exec.Command(executable, plan.Args...)
	configureDetachedDaemon(cmd)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not start daemon: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return waitForUpdatedDaemon(plan.PID)
}

// HTTP shutdown precedes deferred cleanup (including daemon.json removal and
// releasing the instance lock). Starting in that gap makes the replacement exit
// with ErrAlreadyRunning. Acquiring the lock proves cleanup has finished.
func waitForDaemonShutdown(timeout time.Duration) error {
	return waitForDaemonRelease(timeout, func() error {
		if daemonHealthy() {
			return daemon.ErrAlreadyRunning
		}
		lock, err := daemon.AcquireInstanceLock()
		if err != nil {
			return err
		}
		lock.Release()
		return nil
	})
}

func waitForDaemonRelease(timeout time.Duration, probe func() error) error {
	deadline := time.Now().Add(timeout)
	for {
		err := probe()
		if err == nil {
			return nil
		}
		if !errors.Is(err, daemon.ErrAlreadyRunning) {
			return err
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("timed out waiting for daemon cleanup")
		}
		time.Sleep(150 * time.Millisecond)
	}
}

func waitForUpdatedDaemon(oldPID int) error {
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		info, _, err := apiCall("GET", "/api/v1/health", nil)
		if err == nil && info.PID != oldPID {
			fmt.Println("Tako daemon restarted.")
			return nil
		}
		time.Sleep(150 * time.Millisecond)
	}
	return fmt.Errorf("updated, but the new daemon did not become ready; check the Tako logs")
}
