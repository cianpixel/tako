package takocli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/config"
)

const takoServiceName = "tako-daemon.service"
const takoServiceMarker = "# Managed by Tako; use systemctl --user edit tako-daemon for overrides."

type serveServiceManager struct {
	unitDir, executable, pathEnv, takoHome string
	systemctl                              func(...string) (string, error)
	ensureLinger                           func() error
	daemonRunning                          func() bool
	out                                    io.Writer
}

func runServeService(args []string) error {
	if runtime.GOOS != "linux" {
		return errors.New("tako serve service is currently available on Linux with systemd")
	}
	if os.Getuid() == 0 && os.Getenv("SUDO_USER") != "" {
		return errors.New("run tako serve service without sudo so it manages your own user service")
	}
	if len(args) != 1 || (args[0] != "install" && args[0] != "status" && args[0] != "uninstall") {
		return errors.New("usage: tako serve service <install|status|uninstall>")
	}
	configDir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	if !filepath.IsAbs(configDir) {
		return errors.New("the user configuration directory must be absolute")
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	executable, err = filepath.Abs(executable)
	if err != nil {
		return err
	}
	manager := serveServiceManager{
		unitDir:    filepath.Join(configDir, "systemd", "user"),
		executable: executable, pathEnv: os.Getenv("PATH"), takoHome: os.Getenv("TAKO_HOME"),
		systemctl: runUserSystemctl, ensureLinger: ensureUserLinger,
		daemonRunning: daemonHealthy, out: os.Stdout,
	}
	switch args[0] {
	case "install":
		return manager.install()
	case "status":
		return manager.status()
	default:
		return manager.uninstall()
	}
}

func systemdQuote(value string) (string, error) {
	if strings.ContainsAny(value, "\x00\r\n") {
		return "", errors.New("service paths and environment cannot contain newlines")
	}
	return strconv.Quote(strings.ReplaceAll(value, "%", "%%")), nil
}

func (m serveServiceManager) unitContent() (string, error) {
	executable, err := systemdQuote(m.executable)
	if err != nil {
		return "", err
	}
	pathValue, err := systemdQuote("PATH=" + m.pathEnv)
	if err != nil {
		return "", err
	}
	env := "Environment=" + pathValue + "\n"
	if strings.TrimSpace(m.takoHome) != "" {
		home, err := filepath.Abs(strings.TrimSpace(m.takoHome))
		if err != nil {
			return "", err
		}
		value, err := systemdQuote("TAKO_HOME=" + home)
		if err != nil {
			return "", err
		}
		env += "Environment=" + value + "\n"
	}
	return takoServiceMarker + "\n[Unit]\nDescription=Tako daemon\nAfter=network.target\n\n" +
		"[Service]\nType=simple\nExecStart=:" + executable + " serve --wait-existing\n" + env +
		"Restart=on-failure\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n", nil
}

// Keep previously documented user units intact, including custom paths and PATH.
func recognizedTakoUnit(content string) bool {
	if strings.HasPrefix(content, takoServiceMarker+"\n") {
		return true
	}
	if !strings.Contains(content, "Description=Tako daemon") {
		return false
	}
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "ExecStart=") && strings.Contains(line, "tako") &&
			(strings.Contains(line, " serve") || strings.Contains(line, " daemon start")) {
			return true
		}
	}
	return false
}

func (m serveServiceManager) existingUnit() (string, bool, error) {
	path := filepath.Join(m.unitDir, takoServiceName)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if !info.Mode().IsRegular() {
		return "", false, fmt.Errorf("refusing to replace non-regular service file %s", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", false, err
	}
	if !recognizedTakoUnit(string(data)) {
		return "", false, fmt.Errorf("service file %s already exists and is not a recognized Tako service", path)
	}
	return string(data), true, nil
}

func (m serveServiceManager) install() error {
	content, exists, err := m.existingUnit()
	if err != nil {
		return err
	}
	unit, err := m.unitContent()
	if err != nil {
		return err
	}
	if _, err = m.systemctl("show-environment"); err != nil {
		return fmt.Errorf("cannot connect to the systemd user manager: %w", err)
	}
	if err = m.ensureLinger(); err != nil {
		return fmt.Errorf("could not enable startup without an active login: %w", err)
	}
	if !exists {
		if err = os.MkdirAll(m.unitDir, 0700); err != nil {
			return err
		}
		file, err := os.CreateTemp(m.unitDir, ".tako-service-*")
		if err != nil {
			return err
		}
		defer os.Remove(file.Name())
		if err = file.Chmod(0644); err == nil {
			_, err = io.WriteString(file, unit)
		}
		if closeErr := file.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			return err
		}
		// Link atomically without overwriting a unit created concurrently.
		if err = os.Link(file.Name(), filepath.Join(m.unitDir, takoServiceName)); err != nil {
			return err
		}
		if _, err = m.systemctl("daemon-reload"); err != nil {
			return fmt.Errorf("service saved, but systemd reload failed: %w", err)
		}
	} else {
		fmt.Fprintln(m.out, "Using the existing Tako service configuration.")
	}
	if _, err = m.systemctl("enable", takoServiceName); err != nil {
		return fmt.Errorf("could not enable service: %w", err)
	}
	_, activeErr := m.systemctl("is-active", "--quiet", takoServiceName)
	if activeErr == nil {
		fmt.Fprintln(m.out, "Tako service is already running and enabled at startup.")
		return nil
	}
	if exists && !strings.HasPrefix(content, takoServiceMarker+"\n") && m.daemonRunning() {
		fmt.Fprintln(m.out, "The existing daemon was left running. The existing service is enabled and will start after reboot.")
		return nil
	}
	alreadyRunning := m.daemonRunning()
	if _, err = m.systemctl("start", takoServiceName); err != nil {
		return fmt.Errorf("service is enabled, but could not start: %w", err)
	}
	time.Sleep(200 * time.Millisecond)
	if _, err = m.systemctl("is-active", "--quiet", takoServiceName); err != nil {
		return fmt.Errorf("service is enabled but not running; inspect journalctl --user -u tako-daemon: %w", err)
	}
	if alreadyRunning {
		fmt.Fprintln(m.out, "Service enabled. It will take over when the existing daemon stops, without interrupting it.")
	} else {
		fmt.Fprintln(m.out, "Tako service started and enabled at startup.")
	}
	return nil
}

func (m serveServiceManager) status() error {
	output, err := m.systemctl("status", "--no-pager", "--full", takoServiceName)
	if output != "" {
		fmt.Fprint(m.out, output)
		if !strings.HasSuffix(output, "\n") {
			fmt.Fprintln(m.out)
		}
	}
	if err != nil {
		if output != "" {
			return errors.New("service is not running or systemd is unavailable")
		}
		return fmt.Errorf("service is not running or systemd is unavailable: %w", err)
	}
	return nil
}

func (m serveServiceManager) uninstall() error {
	_, exists, err := m.existingUnit()
	if err != nil {
		return err
	}
	if !exists {
		fmt.Fprintln(m.out, "Tako user service is not installed.")
		return nil
	}
	if _, err = m.systemctl("disable", "--now", takoServiceName); err != nil {
		return fmt.Errorf("could not stop and disable service: %w", err)
	}
	if err = os.Remove(filepath.Join(m.unitDir, takoServiceName)); err != nil {
		return err
	}
	if _, err = m.systemctl("daemon-reload"); err != nil {
		return fmt.Errorf("service removed, but systemd reload failed: %w", err)
	}
	fmt.Fprintln(m.out, "Tako user service stopped and removed. User data and lingering settings were preserved.")
	return nil
}

func runUserSystemctl(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", append([]string{"--user"}, args...)...)
	output, err := cmd.CombinedOutput()
	if err != nil {
		detail := strings.TrimSpace(string(output))
		if ctx.Err() != nil {
			return string(output), ctx.Err()
		}
		if detail != "" {
			return string(output), fmt.Errorf("%v: %s", err, detail)
		}
	}
	return string(output), err
}

func ensureUserLinger() error {
	uid := strconv.Itoa(os.Getuid())
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, "loginctl", "show-user", uid, "--property=Linger", "--value").Output()
	if err == nil && strings.TrimSpace(string(output)) == "yes" {
		return nil
	}
	cmd := exec.Command("loginctl", "enable-linger", uid)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err = cmd.Run(); err == nil {
		return nil
	}
	if _, lookupErr := exec.LookPath("sudo"); lookupErr == nil {
		fmt.Fprintln(os.Stderr, "Administrator access is needed to keep the service running after logout.")
		sudo := exec.Command("sudo", "loginctl", "enable-linger", uid)
		sudo.Stdin, sudo.Stdout, sudo.Stderr = os.Stdin, os.Stdout, os.Stderr
		if sudoErr := sudo.Run(); sudoErr == nil {
			return nil
		} else {
			err = sudoErr
		}
	}
	return fmt.Errorf("%v; enable lingering for user %s and retry", err, uid)
}

func daemonHealthy() bool {
	paths, err := config.DefaultPaths()
	if err != nil {
		return false
	}
	info, err := auth.ReadDaemonInfo(paths.DaemonInfoPath)
	if err != nil {
		return false
	}
	request, err := http.NewRequest(http.MethodGet, "http://"+info.Addr+"/api/v1/health", nil)
	if err != nil {
		return false
	}
	request.Header.Set("Authorization", "Bearer "+info.LocalToken)
	client := http.Client{Timeout: 2 * time.Second}
	response, err := client.Do(request)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode == http.StatusOK
}
