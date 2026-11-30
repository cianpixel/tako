//go:build windows

package terminal

import (
	"regexp"
	"runtime"
	"strconv"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestPTYCloseTerminatesDescendants(t *testing.T) {
	shell, command := testPTYCommand(
		`$child = Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60' -PassThru; [Console]::Write('<CHILD:' + $child.Id + '>'); Start-Sleep -Seconds 60`, "",
	)
	process, err := startPlatformPTY(shell, command, "", terminalEnvironment(nil), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	defer process.Close()
	childPID := make(chan uint32, 1)
	go func() {
		var output []byte
		buffer := make([]byte, 4096)
		pattern := regexp.MustCompile(`<CHILD:(\d+)>`)
		for {
			n, err := process.Read(buffer)
			output = append(output, buffer[:n]...)
			if match := pattern.FindSubmatch(output); len(match) > 1 {
				pid, _ := strconv.ParseUint(string(match[1]), 10, 32)
				childPID <- uint32(pid)
				return
			}
			if err != nil {
				childPID <- 0
				return
			}
		}
	}()
	var pid uint32
	select {
	case pid = <-childPID:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for child")
	}
	if pid == 0 {
		t.Fatal("shell did not start descendant")
	}
	child, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(child)
	defer windows.TerminateProcess(child, 1)
	if err := process.Close(); err != nil {
		t.Fatal(err)
	}
	if state, err := windows.WaitForSingleObject(child, 5000); err != nil || state != windows.WAIT_OBJECT_0 {
		t.Fatalf("descendant still running after Close: %d, %v", state, err)
	}
	done := make(chan struct{})
	go func() { _, _ = process.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("shell was not reaped after Close")
	}
	if err := process.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
}

func TestPTYRepeatedSessionsDoNotLeakHandles(t *testing.T) {
	count := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetProcessHandleCount")
	current, err := windows.GetCurrentProcess()
	if err != nil {
		t.Fatal(err)
	}
	handles := func() uint32 {
		var total uint32
		ok, _, err := count.Call(uintptr(current), uintptr(unsafe.Pointer(&total)))
		if ok == 0 {
			t.Fatal(err)
		}
		return total
	}
	run := func() {
		process, err := startPlatformPTY("cmd", "echo done & exit /b 0", "", terminalEnvironment(nil), 80, 24)
		if err != nil {
			t.Fatal(err)
		}
		defer process.Close()
		_ = readPTYToEOF(t, process)
		_, _ = process.Wait()
	}
	run() // Warm up the DLL and basic os.Process machinery.
	// Go caches Windows worker threads, each with thread/event/timer handles.
	// Compare only batches where that pool stays stable, so these runtime-owned
	// handles aren't mistaken for a retained PTY/process/pipe per session.
	for attempt := 0; attempt < 5; attempt++ {
		runtime.GC()
		threadsBefore, _ := runtime.ThreadCreateProfile(nil)
		before := handles()
		for i := 0; i < 12; i++ {
			run()
		}
		runtime.GC()
		threadsAfter, _ := runtime.ThreadCreateProfile(nil)
		if threadsAfter != threadsBefore {
			continue
		}
		deadline := time.Now().Add(3 * time.Second)
		for {
			after := handles()
			if after <= before+4 {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("handle count grew across closed sessions: before=%d after=%d", before, after)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	t.Fatal("Go worker-thread pool did not stabilize for handle measurement")
}
