package takocli

import (
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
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
	binary := filepath.Join(home, ".local", "bin", "tako")
	if err := os.MkdirAll(filepath.Dir(binary), 0700); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("go", "build", "-o", binary, "../../cmd/tako").CombinedOutput(); err != nil {
		t.Fatalf("build: %v: %s", err, out)
	}
	mockServerUpdate(t, home, binary)
	t.Setenv("HOME", home)
	t.Setenv("TAKO_HOME", filepath.Join(home, ".tako"))
	t.Setenv("XDG_RUNTIME_DIR", filepath.Join(home, "no-systemd"))
	if out, err := exec.Command(binary, "--print-url").CombinedOutput(); err != nil {
		t.Fatalf("start: %v: %s", err, out)
	}
	t.Cleanup(func() {
		_, _, _ = apiCall("POST", "/api/v1/daemon/stop", nil)
		_ = waitForDaemonShutdown(5 * time.Second)
	})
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
	// Reproduce a restart invoked inside the daemon's own PTY. Shutdown kills
	// that entire process group, so only an independent helper can finish it.
	_, _, err = apiCall("POST", "/api/v1/terminals", map[string]any{
		"cwd": home, "command": "'" + strings.ReplaceAll(binary, "'", "'\\''") + "' update",
	})
	if err != nil {
		t.Fatalf("create restart terminal: %v", err)
	}
	if err := waitForUpdatedDaemon(after.PID); err != nil {
		logs, _ := os.ReadFile(filepath.Join(home, ".tako", "update-restart.log"))
		t.Fatalf("restart from own PTY: %v\n%s", err, logs)
	}
	// Exercise the Settings endpoint with the same isolated, locally mocked
	// release. No requests reach GitHub and no host installation is modified.
	beforeWeb, _, err := apiCall("GET", "/api/v1/health", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := apiCall("POST", "/api/v1/update", nil); err != nil {
		t.Fatalf("start browser update: %v", err)
	}
	if err := waitForUpdatedDaemon(beforeWeb.PID); err != nil {
		logs, _ := os.ReadFile(filepath.Join(home, ".tako", "web-update.log"))
		t.Fatalf("browser update: %v\n%s", err, logs)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		_, body, err := apiCall("GET", "/api/v1/update/progress", nil)
		if err == nil && strings.Contains(string(body), `"status":"finished"`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("browser update never finished: %s (%v)", body, err)
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = os.Remove(binary)
}

func TestRestartHelperCommand(t *testing.T) {
	for _, managed := range []bool{false, true} {
		plan := daemonRestartPlan{PID: 123, Service: managed, Args: []string{"serve", "--listen", "127.0.0.1:48765"}}
		cmd, err := restartHelperCommand("/home/test user/.local/bin/tako", plan, "/home/test user/restart.log")
		if err != nil {
			t.Fatal(err)
		}
		index := 1
		if managed {
			if cmd.Args[0] != "systemd-run" {
				t.Fatal("restart helper remained inside service cgroup")
			}
			index = -1
			for i, arg := range cmd.Args {
				if strings.HasPrefix(arg, "--unit=tako-daemon") || arg == takoServiceName {
					t.Fatal("helper reuses the daemon service")
				}
				if arg == "--internal-restart" {
					index = i
					break
				}
			}
			if index < 0 || cmd.Args[index-1] != "/home/test user/.local/bin/tako" {
				t.Fatalf("invalid helper command: %v", cmd.Args)
			}
		}
		if cmd.Args[index] != "--internal-restart" {
			t.Fatal("helper would recursively detach")
		}
		var got daemonRestartPlan
		if err := json.Unmarshal([]byte(cmd.Args[index+1]), &got); err != nil {
			t.Fatal(err)
		}
		if got.PID != 123 || got.Service != managed || strings.Join(got.Args, " ") != strings.Join(plan.Args, " ") {
			t.Fatalf("restart plan changed: %+v", got)
		}
		if cmd.Stdin != nil {
			t.Fatal("helper inherited terminal stdin")
		}
	}
}

func TestValidRestartArgs(t *testing.T) {
	for _, args := range [][]string{{"serve"}, {"serve", "--listen", "0.0.0.0:47821"}, {"daemon", "start"}, {"--daemon-child"}} {
		if !validRestartArgs(args) {
			t.Fatalf("rejected daemon arguments: %v", args)
		}
	}
	for _, args := range [][]string{nil, {"update"}, {"daemon", "stop"}, {"serve", "service", "install"}, {"--daemon-child", "update"}} {
		if validRestartArgs(args) {
			t.Fatalf("accepted non-daemon arguments: %v", args)
		}
	}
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
