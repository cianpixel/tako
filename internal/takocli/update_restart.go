package takocli

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/config"
)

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
			return func(_ string) error {
				fmt.Println("Restarting Tako user service; active terminals will stop.")
				if _, err := runUserSystemctl("restart", takoServiceName); err != nil {
					return fmt.Errorf("updated, but service restart failed: %w", err)
				}
				return waitForUpdatedDaemon(info.PID)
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
	if len(args) < 2 || (args[1] != "serve" && args[1] != "daemon" && args[1] != "--daemon-child") {
		return nil, fmt.Errorf("cannot safely restart the running daemon automatically; stop it before updating")
	}
	if args[1] == "daemon" && (len(args) < 3 || args[2] != "start") {
		return nil, fmt.Errorf("unsupported daemon command")
	}
	return func(executable string) error {
		fmt.Println("Restarting Tako daemon; active terminals will stop.")
		if _, _, err := apiCall("POST", "/api/v1/daemon/stop", nil); err != nil {
			return fmt.Errorf("updated, but could not stop the daemon: %w", err)
		}
		deadline := time.Now().Add(30 * time.Second)
		for daemonHealthy() && time.Now().Before(deadline) {
			time.Sleep(150 * time.Millisecond)
		}
		if daemonHealthy() {
			return fmt.Errorf("updated, but the daemon did not stop")
		}
		paths, err := config.DefaultPaths()
		if err != nil {
			return fmt.Errorf("updated, but cannot resolve daemon log: %w", err)
		}
		logFile, err := os.OpenFile(filepath.Join(paths.DataDir, "cli-daemon.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return fmt.Errorf("updated, but could not open daemon log: %w", err)
		}
		cmd := exec.Command(executable, args[1:]...)
		configureDetachedDaemon(cmd)
		cmd.Stdout, cmd.Stderr = logFile, logFile
		err = cmd.Start()
		_ = logFile.Close()
		if err != nil {
			return fmt.Errorf("updated, but could not restart daemon: %w", err)
		}
		go func() { _ = cmd.Wait() }()
		return waitForUpdatedDaemon(info.PID)
	}, nil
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
