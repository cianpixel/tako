package releaseinstall

import (
	_ "embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

//go:embed install.sh
var installer []byte

// Run executes the bundled installer, which validates the release asset before installation.
func Run(kind string) error {
	if runtime.GOOS != "linux" || runtime.GOARCH != "amd64" {
		return fmt.Errorf("updates are available on Linux amd64 only")
	}
	if kind != "server" && kind != "desktop" && kind != "hub" {
		return fmt.Errorf("unsupported installation type %q", kind)
	}
	dir, err := os.MkdirTemp("", "tako-update-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "install.sh")
	if err := os.WriteFile(path, installer, 0600); err != nil {
		return err
	}
	name, args := "sh", []string{path, kind}
	if kind != "server" && os.Geteuid() != 0 {
		name, args = "sudo", []string{"sh", path, kind}
	}
	cmd := exec.Command(name, args...)
	if kind == "server" {
		for _, entry := range os.Environ() {
			if !strings.HasPrefix(entry, "TAKO_INSTALL_SKIP_RESTART=") {
				cmd.Env = append(cmd.Env, entry)
			}
		}
		cmd.Env = append(cmd.Env, "TAKO_INSTALL_SKIP_RESTART=1")
	}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("update failed: %w", err)
	}
	return nil
}

// TakoKind limits in-place updates to the paths created by the official installers.
func TakoKind(executable, home string) (string, error) {
	resolved, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return "", err
	}
	if resolved == filepath.Join(home, ".local", "bin", "tako") && home != "" {
		return "server", nil
	}
	if resolved == "/usr/bin/tako" {
		return "desktop", nil
	}
	return "", fmt.Errorf("unsupported installation at %s; update using the method used to install it", resolved)
}

func HubPath(executable string) error {
	resolved, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return err
	}
	if resolved != "/opt/tako-hub/tako-hub" {
		return fmt.Errorf("unsupported Hub installation at %s; update using the method used to install it", resolved)
	}
	return nil
}
