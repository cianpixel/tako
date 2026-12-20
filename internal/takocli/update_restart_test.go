package takocli

import (
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/daemon"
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
		logs, _ := os.ReadFile(filepath.Join(home, ".tako", "cli-daemon.log"))
		t.Fatalf("restart: %v: %s\ndaemon log:\n%s", err, out, logs)
	}
	after, _, err := apiCall("GET", "/api/v1/health", nil)
	if err != nil || after.PID == before.PID {
		t.Fatalf("daemon did not restart: %v", err)
	}
	_ = os.Remove(binary)
}

func TestWaitForDaemonRelease(t *testing.T) {
	// Simulate HTTP already being down while deferred cleanup holds the lock.
	cleaned := make(chan struct{})
	probed := make(chan struct{}, 1)
	done := make(chan error, 1)
	go func() {
		done <- waitForDaemonRelease(5*time.Second, func() error {
			select {
			case probed <- struct{}{}:
			default:
			}
			select {
			case <-cleaned:
				return nil
			default:
				return daemon.ErrAlreadyRunning
			}
		})
	}()
	<-probed
	select {
	case err := <-done:
		t.Fatalf("returned before cleanup finished: %v", err)
	default:
	}
	close(cleaned)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if err := waitForDaemonRelease(0, func() error { return daemon.ErrAlreadyRunning }); err == nil {
		t.Fatal("locked daemon did not time out")
	}
	want := errors.New("cannot open lock")
	if err := waitForDaemonRelease(time.Second, func() error { return want }); !errors.Is(err, want) {
		t.Fatalf("unexpected lock error: %v", err)
	}
}

func TestDaemonShutdownWaitsForInstanceLock(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux profile-scoped lock")
	}
	t.Setenv("TAKO_HOME", t.TempDir())
	lock, err := daemon.AcquireInstanceLock()
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	// No health endpoint exists, but the old daemon's lock still blocks restart.
	if err := waitForDaemonShutdown(0); err == nil {
		t.Fatal("restart ignored the old daemon's lock")
	}
	lock.Release()
	if err := waitForDaemonShutdown(time.Second); err != nil {
		t.Fatal(err)
	}
}
