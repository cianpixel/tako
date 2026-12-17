package takocli

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestUpdateRestartsDetachedDaemon(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux restart behavior")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:47821")
	if err != nil {
		t.Skip("default daemon port is already in use")
	}
	_ = listener.Close()
	home := t.TempDir()
	binary := filepath.Join(home, "tako")
	if out, err := exec.Command("go", "build", "-o", binary, "../../cmd/tako").CombinedOutput(); err != nil {
		t.Fatalf("build: %v: %s", err, out)
	}
	t.Setenv("HOME", home)
	t.Setenv("TAKO_HOME", filepath.Join(home, ".tako"))
	t.Setenv("XDG_RUNTIME_DIR", filepath.Join(home, "no-systemd"))
	if out, err := exec.Command(binary, "--print-url").CombinedOutput(); err != nil {
		t.Fatalf("start: %v: %s", err, out)
	}
	t.Cleanup(func() { _, _, _ = apiCall("POST", "/api/v1/daemon/stop", nil) })
	before, _, err := apiCall("GET", "/api/v1/health", nil)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(binary, "daemon", "restart").CombinedOutput(); err != nil {
		t.Fatalf("restart: %v: %s", err, out)
	}
	after, _, err := apiCall("GET", "/api/v1/health", nil)
	if err != nil || after.PID == before.PID {
		t.Fatalf("daemon did not restart: %v", err)
	}
	_ = os.Remove(binary)
}
