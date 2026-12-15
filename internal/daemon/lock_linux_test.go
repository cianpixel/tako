package daemon

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"testing"
	"time"
)

func TestLinuxDaemonLockReleasedAfterProcessExit(t *testing.T) {
	if os.Getenv("TAKO_LOCK_TEST_CHILD") == "1" {
		lock, err := AcquireInstanceLock()
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Release()
		fmt.Println("locked")
		time.Sleep(time.Minute)
		return
	}
	t.Setenv("TAKO_HOME", t.TempDir())
	cmd := exec.Command(os.Args[0], "-test.run=^TestLinuxDaemonLockReleasedAfterProcessExit$")
	cmd.Env = append(os.Environ(), "TAKO_LOCK_TEST_CHILD=1")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	if !bufio.NewScanner(stdout).Scan() {
		t.Fatal("child did not acquire lock")
	}
	if lock, err := AcquireInstanceLock(); err == nil {
		lock.Release()
		t.Fatal("second daemon acquired lock")
	} else if !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("expected already-running error, got %v", err)
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	lock, err := AcquireInstanceLock()
	if err != nil {
		t.Fatalf("lock remained held after process exit: %v", err)
	}
	lock.Release()
}
