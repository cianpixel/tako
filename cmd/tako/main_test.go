package main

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
	listener, err := net.Listen("tcp", "127.0.0.1:47821")
	if err != nil {
		t.Skip("default daemon port is already in use")
	}
	_ = listener.Close()
	root := t.TempDir()
	binary := filepath.Join(root, "tako-cli")
	if runtime.GOOS == "windows" {
		binary += ".exe"
	}
	build := exec.Command("go", "build", "-o", binary, ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v\n%s", err, out)
	}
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
	if out, err := run("daemon", "stop"); err != nil {
		t.Fatalf("stop daemon: %v\n%s", err, out)
	}
}

func TestGraphicalSession(t *testing.T) {
	t.Setenv("SSH_CONNECTION", "remote")
	if graphicalSession() {
		t.Fatal("SSH sessions should print connection instructions")
	}
}
