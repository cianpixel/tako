package takocli

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestServiceInstallAndUninstall(t *testing.T) {
	root := t.TempDir()
	var output bytes.Buffer
	var calls []string
	running := true
	serviceActive := false
	m := serveServiceManager{
		unitDir:    filepath.Join(root, "systemd", "user"),
		executable: filepath.Join(root, "path with space", "ta$ko%bin"),
		pathEnv:    "/usr/bin:/home/user/tools%1", takoHome: filepath.Join(root, "data"),
		daemonRunning: func() bool { return running },
		ensureLinger:  func() error { calls = append(calls, "linger"); return nil },
		out:           &output,
		systemctl: func(args ...string) (string, error) {
			calls = append(calls, strings.Join(args, " "))
			if args[0] == "start" {
				serviceActive = true
			}
			if args[0] == "is-active" && !serviceActive {
				return "", errors.New("inactive")
			}
			return "", nil
		},
	}
	if err := m.install(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(m.unitDir, takoServiceName))
	if err != nil {
		t.Fatal(err)
	}
	unit := string(data)
	for _, text := range []string{
		"ExecStart=:", "ta$ko%%bin", "serve --wait-existing",
		`Environment="PATH=/usr/bin:/home/user/tools%%1"`,
		"Environment=\"TAKO_HOME=",
		"Restart=on-failure",
	} {
		if !strings.Contains(unit, text) {
			t.Fatalf("unit missing %q: %s", text, unit)
		}
	}
	if !strings.Contains(output.String(), "without interrupting") {
		t.Fatalf("missing takeover message: %s", output.String())
	}
	if !strings.Contains(strings.Join(calls, "|"), "start "+takoServiceName) {
		t.Fatalf("service not started: %v", calls)
	}
	before := append([]byte(nil), data...)
	output.Reset()
	if err := m.install(); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile(filepath.Join(m.unitDir, takoServiceName))
	if err != nil || !bytes.Equal(data, before) {
		t.Fatal("reinstall changed service configuration")
	}
	if err := m.uninstall(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(m.unitDir, takoServiceName)); !os.IsNotExist(err) {
		t.Fatal("service file remains")
	}
	if !strings.Contains(strings.Join(calls, "|"), "disable --now "+takoServiceName) {
		t.Fatalf("service not disabled: %v", calls)
	}
	running = false
	if err := m.uninstall(); err != nil {
		t.Fatal(err)
	}
}

func TestSystemdAcceptsGeneratedUnit(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("systemd is Linux-specific")
	}
	analyzer, err := exec.LookPath("systemd-analyze")
	if err != nil {
		t.Skip("systemd-analyze is not installed")
	}
	root := t.TempDir()
	executable := filepath.Join(root, "path with spaces", "tako$server%bin")
	if err := os.MkdirAll(filepath.Dir(executable), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(executable, []byte("#!/bin/sh\nexit 0\n"), 0755); err != nil {
		t.Fatal(err)
	}
	m := serveServiceManager{executable: executable, pathEnv: "/usr/bin:/bin", takoHome: filepath.Join(root, "data")}
	unit, err := m.unitContent()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, takoServiceName)
	if err := os.WriteFile(path, []byte(unit), 0644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(analyzer, "verify", path).CombinedOutput(); err != nil {
		t.Fatalf("systemd rejected the generated unit: %v\n%s", err, out)
	}
}

func TestServicePreservesLegacyAndRejectsForeignUnit(t *testing.T) {
	root := t.TempDir()
	var output bytes.Buffer
	var calls []string
	unitPath := filepath.Join(root, takoServiceName)
	legacy := "[Unit]\nDescription=Tako daemon\n[Service]\nExecStart=%h/.local/bin/tako-cli daemon start\nEnvironment=PATH=custom\n"
	if err := os.WriteFile(unitPath, []byte(legacy), 0644); err != nil {
		t.Fatal(err)
	}
	m := serveServiceManager{
		unitDir: root, executable: "/usr/bin/tako", pathEnv: "/bin", out: &output,
		daemonRunning: func() bool { return true }, ensureLinger: func() error { return nil },
		systemctl: func(args ...string) (string, error) {
			calls = append(calls, strings.Join(args, " "))
			if args[0] == "is-active" {
				return "", errors.New("inactive")
			}
			return "", nil
		},
	}
	if err := m.install(); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(unitPath)
	if string(data) != legacy {
		t.Fatal("legacy unit was overwritten")
	}
	if strings.Contains(strings.Join(calls, "|"), "start "+takoServiceName) {
		t.Fatal("legacy service started over active daemon")
	}
	if !strings.Contains(output.String(), "after reboot") {
		t.Fatalf("legacy status: %s", output.String())
	}
	if err := os.WriteFile(unitPath, []byte("[Service]\nExecStart=/some-other-program\n"), 0644); err != nil {
		t.Fatal(err)
	}
	calls = nil
	if err := m.install(); err == nil {
		t.Fatal("accepted unrelated unit")
	}
	if err := m.uninstall(); err == nil {
		t.Fatal("removed unrelated unit")
	}
	if len(calls) != 0 {
		t.Fatalf("systemd modified for unrelated unit: %v", calls)
	}
}

func TestServiceDoesNotInstallWhenLingerFails(t *testing.T) {
	root := t.TempDir()
	m := serveServiceManager{
		unitDir: root, executable: "/usr/bin/tako", pathEnv: "/bin", out: &bytes.Buffer{},
		daemonRunning: func() bool { return false },
		ensureLinger:  func() error { return errors.New("denied") },
		systemctl:     func(...string) (string, error) { return "", nil },
	}
	if err := m.install(); err == nil {
		t.Fatal("linger failure was ignored")
	}
	if _, err := os.Stat(filepath.Join(root, takoServiceName)); !os.IsNotExist(err) {
		t.Fatal("service file created despite failure")
	}
}
