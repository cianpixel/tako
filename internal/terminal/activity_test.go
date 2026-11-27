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

func TestActivityTrackerWorkingPermissionAndDoneTransitions(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	t1 := tr.startedAt.Add(3 * time.Second)

	// 1. Submit prompt (Enter) + Braille spinner triggers "working" with extended 8.5s timeout
	tr.OnInput([]byte("\r"), t1)
	st, changed, timeout := tr.OnOutput([]byte("\x1b[33m⠋ Working (esc to interrupt)\x1b[0m"), t1.Add(100*time.Millisecond))
	if !changed || st != "working" || timeout != activeIdleTimeout {
		t.Fatalf("expected working with activeIdleTimeout, got state=%q changed=%v timeout=%v", st, changed, timeout)
	}

	// 2. Permission prompt switches to "permission" and stops idle timer
	st, changed, timeout = tr.OnOutput([]byte("Would you like to run `rm -rf dist`? Press Enter to confirm."), t1.Add(1*time.Second))
	if !changed || st != "permission" || timeout >= 0 {
		t.Fatalf("expected permission with stop timer (<0), got state=%q changed=%v timeout=%v", st, changed, timeout)
	}

	// 3. Approving with Enter switches back to "working"
	st, changed = tr.OnInput([]byte("\r"), t1.Add(2*time.Second))
	if !changed || st != "working" {
		t.Fatalf("expected working after approval Enter, got state=%q changed=%v", st, changed)
	}

	// 4. Silence timeout completes turn -> "done"
	st, changed = tr.OnIdleTimeout()
	if !changed || st != "done" {
		t.Fatalf("expected done on idle timeout, got state=%q changed=%v", st, changed)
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
