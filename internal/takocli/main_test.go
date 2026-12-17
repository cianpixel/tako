package takocli

import (
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Exercise the actual executable and detached process with an isolated Tako home.
func TestCLIStartsAndReusesDaemon(t *testing.T) {
	root := t.TempDir()
	binary := filepath.Join(root, "tako")
	if runtime.GOOS == "windows" {
		binary += ".exe"
	}
	build := exec.Command("go", "build", "-o", binary, "../../cmd/tako")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v\n%s", err, out)
	}
	if out, err := exec.Command(binary, "--help").CombinedOutput(); err != nil {
		t.Fatalf("execute built CLI: %v\n%s", err, out)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:47821")
	if err != nil {
		t.Skip("default daemon port is already in use")
	}
	_ = listener.Close()
	home := filepath.Join(root, "home")
	if err := os.Mkdir(home, 0700); err != nil {
		t.Fatal(err)
	}
	env := append(os.Environ(), "TAKO_HOME="+filepath.Join(home, ".tako"), "HOME="+home,
		"USERPROFILE="+home, "SSH_CONNECTION=127.0.0.1 10000 127.0.0.1 22", "DISPLAY=", "WAYLAND_DISPLAY=")
	run := func(args ...string) ([]byte, error) {
		cmd := exec.Command(binary, args...)
		cmd.Env = env
		return cmd.CombinedOutput()
	}
	t.Cleanup(func() { _, _ = run("daemon", "stop") })
	out, err := run()
	if err != nil {
		t.Fatalf("start CLI: %v\n%s", err, out)
	}
	text := string(out)
	if !strings.Contains(text, "ssh -L 47821:127.0.0.1:47821 USER@SERVER") ||
		!strings.Contains(text, "http://127.0.0.1:47821/auth/bootstrap?code=") {
		t.Fatalf("missing headless URL or tunnel instructions: %s", text)
	}
	infoPath := filepath.Join(home, ".tako", "daemon.json")
	readPID := func() int {
		data, err := os.ReadFile(infoPath)
		if err != nil {
			t.Fatal(err)
		}
		var info struct {
			PID int `json:"pid"`
		}
		if err := json.Unmarshal(data, &info); err != nil || info.PID == 0 {
			t.Fatalf("invalid daemon info: %v", err)
		}
		return info.PID
	}
	firstPID := readPID()
	out, err = run("--print-url")
	if err != nil {
		t.Fatalf("print URL: %v\n%s", err, out)
	}
	login, err := url.Parse(strings.TrimSpace(string(out)))
	if err != nil || login.Host != "127.0.0.1:47821" || login.Path != "/auth/bootstrap" || login.Query().Get("code") == "" {
		t.Fatalf("invalid login URL")
	}
	if firstPID != readPID() {
		t.Fatal("running daemon was replaced")
	}
	client := http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get(login.String())
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusSeeOther {
		t.Fatalf("bootstrap returned %d", resp.StatusCode)
	}
	standby := exec.Command(binary, "serve", "--wait-existing", "--addr", "127.0.0.1:0")
	standby.Env = env
	if err := standby.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = standby.Process.Kill(); _, _ = standby.Process.Wait() })
	time.Sleep(1500 * time.Millisecond)
	if readPID() != firstPID {
		t.Fatal("standby interrupted the running daemon")
	}
	if out, err := run("daemon", "stop"); err != nil {
		t.Fatalf("stop daemon: %v\n%s", err, out)
	}
	takeoverDeadline := time.Now().Add(20 * time.Second)
	for {
		data, err := os.ReadFile(infoPath)
		var info struct {
			PID int `json:"pid"`
		}
		if err == nil && json.Unmarshal(data, &info) == nil && info.PID != 0 && info.PID != firstPID {
			if _, err = run("daemon", "status"); err == nil {
				break
			}
		}
		if time.Now().After(takeoverDeadline) {
			t.Fatal("standby did not take over")
		}
		time.Sleep(100 * time.Millisecond)
	}
	if out, err := run("daemon", "stop"); err != nil {
		t.Fatalf("stop takeover daemon: %v %s", err, out)
	}
	if err := standby.Wait(); err != nil {
		t.Fatalf("takeover server exit: %v", err)
	}
	// A foreground server is suitable for service managers and shares the same
	// CLI and login flow as the automatically started background daemon.
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(infoPath); os.IsNotExist(err) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	serve := exec.Command(binary, "serve", "--addr", "127.0.0.1:0")
	serve.Env = env
	if err := serve.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = serve.Process.Kill(); _, _ = serve.Process.Wait() })
	deadline = time.Now().Add(20 * time.Second)
	for {
		if _, err := run("daemon", "status"); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("foreground server did not start")
		}
		time.Sleep(100 * time.Millisecond)
	}
	if out, err := run("--print-url"); err != nil || !strings.Contains(string(out), "/auth/bootstrap?code=") {
		t.Fatalf("foreground server URL: %v", err)
	}
	if out, err := run("daemon", "stop"); err != nil {
		t.Fatalf("stop foreground server: %v %s", err, out)
	}
	if err := serve.Wait(); err != nil {
		t.Fatalf("foreground server exit: %v", err)
	}
	if runtime.GOOS == "linux" {
		marker := filepath.Join(root, "desktop-started")
		desktop := filepath.Join(root, "tako-desktop")
		if err := os.WriteFile(desktop, []byte("#!/bin/sh\nprintf started > \"$TAKO_TEST_DESKTOP_MARKER\"\n"), 0755); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(binary)
		cmd.Env = append(env, "SSH_CONNECTION=", "SSH_TTY=", "DISPLAY=:1", "TAKO_TEST_DESKTOP_MARKER="+marker)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("open desktop: %v %s", err, out)
		}
		deadline := time.Now().Add(5 * time.Second)
		for {
			if _, err := os.Stat(marker); err == nil {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("desktop was not launched")
			}
			time.Sleep(50 * time.Millisecond)
		}
		mockBin := filepath.Join(root, "mock-bin")
		if err := os.Mkdir(mockBin, 0700); err != nil {
			t.Fatal(err)
		}
		systemctl := "#!/bin/sh\nif [ \"$2\" = is-active ] && [ ! -f \"$TAKO_TEST_SERVICE_STATE\" ]; then exit 3; fi\nif [ \"$2\" = start ]; then touch \"$TAKO_TEST_SERVICE_STATE\"; fi\nexit 0\n"
		loginctl := "#!/bin/sh\nif [ \"$1\" = show-user ]; then echo yes; fi\nexit 0\n"
		if err := os.WriteFile(filepath.Join(mockBin, "systemctl"), []byte(systemctl), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(mockBin, "loginctl"), []byte(loginctl), 0755); err != nil {
			t.Fatal(err)
		}
		configRoot := filepath.Join(root, "config")
		serviceEnv := append(env, "PATH="+mockBin+string(os.PathListSeparator)+os.Getenv("PATH"), "XDG_CONFIG_HOME="+configRoot, "TAKO_TEST_SERVICE_STATE="+filepath.Join(root, "service-started"))
		service := func(action string) ([]byte, error) {
			cmd := exec.Command(binary, "serve", "service", action)
			cmd.Env = serviceEnv
			return cmd.CombinedOutput()
		}
		if out, err := service("install"); err != nil {
			t.Fatalf("install service: %v %s", err, out)
		}
		unitPath := filepath.Join(configRoot, "systemd", "user", takoServiceName)
		if _, err := os.Stat(unitPath); err != nil {
			t.Fatalf("service unit missing: %v", err)
		}
		if out, err := service("status"); err != nil {
			t.Fatalf("service status: %v %s", err, out)
		}
		if out, err := service("uninstall"); err != nil {
			t.Fatalf("uninstall service: %v %s", err, out)
		}
		if _, err := os.Stat(unitPath); !os.IsNotExist(err) {
			t.Fatal("service unit not removed")
		}
	}
}

func TestGraphicalSession(t *testing.T) {
	t.Setenv("SSH_CONNECTION", "remote")
	if graphicalSession() {
		t.Fatal("SSH sessions should print connection instructions")
	}
}

func TestFindInstalledDesktop(t *testing.T) {
	root := t.TempDir()
	var cli, desktop string
	if runtime.GOOS == "windows" {
		cli = filepath.Join(root, "bin", "tako.exe")
		desktop = filepath.Join(root, "tako.exe")
	} else {
		cli = filepath.Join(root, "bin", "tako")
		desktop = filepath.Join(root, "lib", "tako", "tako-desktop")
	}
	if err := os.MkdirAll(filepath.Dir(cli), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(desktop), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cli, []byte("cli"), 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat("/usr/lib/tako/tako-desktop"); runtime.GOOS != "linux" || os.IsNotExist(err) {
		if findDesktopBinary(cli) != "" {
			t.Fatal("found desktop before it existed")
		}
	}
	if err := os.WriteFile(desktop, []byte("desktop"), 0755); err != nil {
		t.Fatal(err)
	}
	if got := findDesktopBinary(cli); filepath.Clean(got) != filepath.Clean(desktop) {
		t.Fatalf("found %q, want %q", got, desktop)
	}
}
