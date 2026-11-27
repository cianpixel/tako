package terminal

import (
	"testing"
	"time"
)

func TestActivityTrackerFiltersStartupResizeAndTypingEcho(t *testing.T) {
	tr := newActivityTracker("codex --no-alt-screen", "codex")
	t0 := tr.startedAt

	// 1. Startup banner within grace window must NOT trigger fake "working"
	st, changed, _ := tr.OnOutput([]byte("Welcome to OpenAI Codex CLI v0.x — type a prompt below"), t0.Add(200*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("expected idle during startup banner, got %q (changed=%v)", st, changed)
	}

	// 2. Typing characters after grace window must NOT trigger fake "working"
	t1 := t0.Add(3 * time.Second)
	tr.OnInput([]byte("hello"), t1)
	st, changed, _ = tr.OnOutput([]byte("› hello world typing echo redraw"), t1.Add(50*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("expected idle on typing echo, got %q (changed=%v)", st, changed)
	}

	// 3. Resize redraw must NOT trigger fake "working"
	t2 := t1.Add(2 * time.Second)
	tr.OnResize(t2)
	st, changed, _ = tr.OnOutput([]byte("\x1b[2J\x1b[HFull screen repaint after resize with lots of text"), t2.Add(100*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("expected idle on resize repaint, got %q (changed=%v)", st, changed)
	}
}

func TestActivityTrackerWorkingPermissionInstantDoneAndTitleCapture(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	t1 := tr.startedAt.Add(3 * time.Second)

	// 1. Typing prompt + Enter captures title immediately
	tr.OnInput([]byte("xin chào"), t1)
	_, _, title := tr.OnInput([]byte("\r"), t1.Add(10*time.Millisecond))
	if title != "xin chào" {
		t.Fatalf("expected captured title %q, got %q", "xin chào", title)
	}

	// 2. Braille spinner triggers "working" with extended 8.5s timeout
	st, changed, timeout := tr.OnOutput([]byte("\x1b[33m⠋ Working (esc to interrupt)\x1b[0m"), t1.Add(100*time.Millisecond))
	if !changed || st != "working" || timeout != activeIdleTimeout {
		t.Fatalf("expected working with activeIdleTimeout, got state=%q changed=%v timeout=%v", st, changed, timeout)
	}

	// 3. Permission prompt switches to "permission" and stops idle timer
	st, changed, timeout = tr.OnOutput([]byte("Would you like to run `rm -rf dist`? Press Enter to confirm."), t1.Add(1*time.Second))
	if !changed || st != "permission" || timeout >= 0 {
		t.Fatalf("expected permission with stop timer (<0), got state=%q changed=%v timeout=%v", st, changed, timeout)
	}

	// 4. Approving with Enter switches back to "working"
	st, changed, _ = tr.OnInput([]byte("\r"), t1.Add(2*time.Second))
	if !changed || st != "working" {
		t.Fatalf("expected working after approval Enter, got state=%q changed=%v", st, changed)
	}

	// 5. Codex completion banner switches IMMEDIATELY to "done" (0ms, no waiting!)
	st, changed, timeout = tr.OnOutput([]byte("Worked for 2s • 10:39 AM\n› Ask Codex to do anything\n? for shortcuts"), t1.Add(3*time.Second))
	if !changed || st != "done" || timeout >= 0 {
		t.Fatalf("expected instant done with stop timer (<0), got state=%q changed=%v timeout=%v", st, changed, timeout)
	}
}

func TestActivityTrackerPlainShellNeverSpins(t *testing.T) {
	tr := newActivityTracker("", "PowerShell")
	t1 := tr.startedAt.Add(3 * time.Second)
	tr.OnInput([]byte("\r"), t1)
	st, changed, _ := tr.OnOutput([]byte("⠋ building huge output in plain shell..."), t1.Add(100*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("plain shell must stay idle, got state=%q changed=%v", st, changed)
	}
}
