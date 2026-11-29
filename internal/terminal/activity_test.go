package terminal

import (
	"testing"
	"time"
)

func TestActivityTrackerFiltersStartupResizeAndTypingEcho(t *testing.T) {
	tr := newActivityTracker("codex --no-alt-screen", "codex")
	t0 := tr.startedAt

	// 1. Startup banner within grace window must NOT trigger fake "working"
	st, changed, _, _ := tr.OnOutput([]byte("Welcome to OpenAI Codex CLI v0.x — type a prompt below"), t0.Add(200*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("expected idle during startup banner, got %q (changed=%v)", st, changed)
	}

	// 2. Typing characters after grace window must NOT trigger fake "working"
	t1 := t0.Add(3 * time.Second)
	tr.OnInput([]byte("hello"), t1)
	st, changed, _, _ = tr.OnOutput([]byte("› hello world typing echo redraw"), t1.Add(50*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("expected idle on typing echo, got %q (changed=%v)", st, changed)
	}

	// 3. Resize redraw must NOT trigger fake "working"
	t2 := t1.Add(2 * time.Second)
	tr.OnResize(t2)
	st, changed, _, _ = tr.OnOutput([]byte("\x1b[2J\x1b[HFull screen repaint after resize with lots of text"), t2.Add(100*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("expected idle on resize repaint, got %q (changed=%v)", st, changed)
	}
}

func TestResumedSessionTranscriptReplayStaysIdle(t *testing.T) {
	// 1. Resumed Codex replaying historical spinner + past quota error must stay idle (no false red failed dot)
	codex := newActivityTracker("codex resume 019d-session", "Phân tích UX")
	t0 := codex.startedAt.Add(3 * time.Second)
	st, changed, _, _ := codex.OnOutput([]byte("⠋ Running command...\r\n■ You've hit your usage limit. Try again later.\r\n"), t0)
	if changed || st != "idle" {
		t.Fatalf("resumed codex transcript replay must stay idle, got %q (changed=%v)", st, changed)
	}

	// 2. Resumed AGY replaying historical approval prompt text must stay idle (no false ? permission badge)
	agy := newActivityTracker("agy resume 9148-session", "Antigravity")
	st, changed, _, _ = agy.OnOutput([]byte("Previous turn asked: Would you like to run `git status`? Waiting for approval.\r\n"), t0)
	if changed || st != "idle" {
		t.Fatalf("resumed agy transcript replay must stay idle, got %q (changed=%v)", st, changed)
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
	st, changed, timeout, _ := tr.OnOutput([]byte("\x1b[33m⠋ Working (esc to interrupt)\x1b[0m"), t1.Add(100*time.Millisecond))
	if !changed || st != "working" || timeout != activeIdleTimeout {
		t.Fatalf("expected working with activeIdleTimeout, got state=%q changed=%v timeout=%v", st, changed, timeout)
	}

	// 3. Permission prompt switches to "permission" and stops idle timer
	st, changed, timeout, _ = tr.OnOutput([]byte("Would you like to run `rm -rf dist`? Press Enter to confirm."), t1.Add(1*time.Second))
	if !changed || st != "permission" || timeout >= 0 {
		t.Fatalf("expected permission with stop timer (<0), got state=%q changed=%v timeout=%v", st, changed, timeout)
	}

	// 4. Approving with Enter switches back to "working"
	st, changed, _ = tr.OnInput([]byte("\r"), t1.Add(2*time.Second))
	if !changed || st != "working" {
		t.Fatalf("expected working after approval Enter, got state=%q changed=%v", st, changed)
	}

	// Repainting an old footer cannot complete the active turn.
	st, changed, _, _ = tr.OnOutput([]byte("Worked for 2s\nAsk Codex to do anything\n? for shortcuts"), t1.Add(3*time.Second))
	if changed || st != "working" {
		t.Fatalf("footer completed an active turn: %q", st)
	}
	st, changed = tr.OnIdleTimeout()
	if !changed || st != "idle" {
		t.Fatalf("silence should only clear the working indicator: %q", st)
	}

}

func TestActivityTrackerPlainShellNeverSpins(t *testing.T) {
	tr := newActivityTracker("", "PowerShell")
	t1 := tr.startedAt.Add(3 * time.Second)
	tr.OnInput([]byte("\r"), t1)
	st, changed, _, _ := tr.OnOutput([]byte("⠋ building huge output in plain shell..."), t1.Add(100*time.Millisecond))
	if changed || st != "idle" {
		t.Fatalf("plain shell must stay idle, got state=%q changed=%v", st, changed)
	}
}

func TestActivityTrackerHookAuthoritative(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	t1 := tr.startedAt.Add(3 * time.Second)

	// 1. UserPromptSubmit -> working + captures prompt title
	st, changed, title := tr.OnHookEvent("UserPromptSubmit", "", "ping")
	if !changed || st != "working" || title != "ping" {
		t.Fatalf("expected working+ping, got state=%q changed=%v title=%q", st, changed, title)
	}

	// 2. PermissionRequest -> permission
	st, changed, _ = tr.OnHookEvent("PermissionRequest", "Bash", "")
	if !changed || st != "permission" {
		t.Fatalf("expected permission, got state=%q changed=%v", st, changed)
	}

	// 3. Stop -> instant done
	st, changed, _ = tr.OnHookEvent("Stop", "", "")
	if !changed || st != "done" {
		t.Fatalf("expected done on Stop, got state=%q changed=%v", st, changed)
	}

	// 4. Subsequent noisy PTY output must NOT flip hook-authoritative terminal back to working
	st, changed, _, _ = tr.OnOutput([]byte("⠋ late terminal redraw frame"), t1.Add(50*time.Millisecond))
	if changed || st != "done" {
		t.Fatalf("expected PTY noise ignored after hook authority, got state=%q changed=%v", st, changed)
	}
}

func TestActivityTrackerOSCTitleAndManualRenameLock(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	t1 := tr.startedAt.Add(3 * time.Second)

	// Even when hook-authoritative, OSC title updates from agent must be captured
	tr.OnHookEvent("SessionStart", "", "")

	// 1. Noisy Windows shell/generic titles are ignored
	_, _, _, title := tr.OnOutput([]byte("\x1b]0;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\x07\x1b]2;Codex\x07"), t1)
	if title != "" {
		t.Fatalf("expected noisy/generic OSC titles ignored, got %q", title)
	}

	// 2. Meaningful agent OSC title strips leading sparkle/spinner glyphs and trailing " | <project>"
	_, _, _, title = tr.OnOutput([]byte("\x1b]0;✳ Fix login timeout | FlowExtension\x07"), t1.Add(100*time.Millisecond))
	if title != "Fix login timeout" {
		t.Fatalf("expected sanitized OSC title %q, got %q", "Fix login timeout", title)
	}

	// 3. Re-emitting same title with a different spinner glyph or blinking Action Required prefix is deduplicated
	_, _, _, title = tr.OnOutput([]byte("\x1b]2;⠋ Fix login timeout\x1b\\"), t1.Add(200*time.Millisecond))
	if title != "" {
		t.Fatalf("expected duplicate OSC title suppressed, got %q", title)
	}
	_, _, _, title = tr.OnOutput([]byte("\x1b]0;[!] Action Required | Fix login timeout | FlowExtension\x07"), t1.Add(250*time.Millisecond))
	if title != "" {
		t.Fatalf("expected blinking Action Required duplicate suppressed, got %q", title)
	}
	_, _, _, title = tr.OnOutput([]byte("\x1b]0;[.] Action Required | New task title | orca\x07"), t1.Add(280*time.Millisecond))
	if title != "New task title" {
		t.Fatalf("expected stripped Action Required title %q, got %q", "New task title", title)
	}

	// 4. Manual rename locks title against further OSC or hook overwrites
	tr.OnManualRename()
	_, _, _, title = tr.OnOutput([]byte("\x1b]0;✳ Another task title\x07"), t1.Add(300*time.Millisecond))
	if title != "" {
		t.Fatalf("expected OSC title ignored after manual rename, got %q", title)
	}
	_, _, hookTitle := tr.OnHookEvent("UserPromptSubmit", "", "some prompt")
	if hookTitle != "" {
		t.Fatalf("expected hook prompt title ignored after manual rename, got %q", hookTitle)
	}
}

func TestActivityTrackerInterruptedSurvivesStopHook(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	t1 := tr.startedAt.Add(3 * time.Second)

	// 1. UserPromptSubmit -> working
	st, changed, _ := tr.OnHookEvent("UserPromptSubmit", "", "refactor")
	if !changed || st != "working" {
		t.Fatalf("expected working, got state=%q changed=%v", st, changed)
	}

	// 2. Pressing Esc while working -> interrupted
	st, changed, _ = tr.OnInput([]byte{0x1b}, t1)
	if !changed || st != "interrupted" {
		t.Fatalf("expected interrupted on Esc, got state=%q changed=%v", st, changed)
	}

	// 3. Trailing Stop hook from aborted turn must preserve interrupted (not overwrite with done)
	st, changed, _ = tr.OnHookEvent("Stop", "", "")
	if changed || st != "interrupted" {
		t.Fatalf("expected interrupted preserved on Stop, got state=%q changed=%v", st, changed)
	}

	// 4. Starting a new prompt transitions back to working, and normal Stop transitions to done
	st, changed, _ = tr.OnHookEvent("UserPromptSubmit", "", "next task")
	if !changed || st != "working" {
		t.Fatalf("expected working on next prompt, got state=%q changed=%v", st, changed)
	}
	st, changed, _ = tr.OnHookEvent("Stop", "", "")
	if !changed || st != "done" {
		t.Fatalf("expected done on normal Stop, got state=%q changed=%v", st, changed)
	}
}

func TestQuotaAndCapacityAbortTransitionsToFailed(t *testing.T) {
	now := time.Now()
	tr := newActivityTracker("codex", "codex")

	// Hook puts tracker into hookAuthoritative + working
	st, changed, _ := tr.OnHookEvent("UserPromptSubmit", "", "fix the bug")
	if !changed || st != "working" {
		t.Fatalf("expected working, got state=%q changed=%v", st, changed)
	}

	// Reconnecting retry notice must NOT falsely mark failed
	st, changed, _, _ = tr.OnOutput([]byte("Reconnecting... 2/5 (rate limit exceeded)\r\n"), now.Add(time.Second))
	if changed || st != "working" {
		t.Fatalf("expected working during retry, got state=%q changed=%v", st, changed)
	}

	// Codex native usage limit notice must transition working -> failed even when hookAuthoritative is true
	st, changed, _, _ = tr.OnOutput([]byte("\x1b[31m■ You've hit your usage limit. Try again at 5:00 PM.\x1b[0m\r\n"), now.Add(2*time.Second))
	if !changed || st != "failed" {
		t.Fatalf("expected failed on usage limit notice, got state=%q changed=%v", st, changed)
	}

	// Trailing Stop must preserve failed
	st, changed, _ = tr.OnHookEvent("Stop", "", "")
	if changed || st != "failed" {
		t.Fatalf("expected failed preserved on Stop, got state=%q changed=%v", st, changed)
	}

	// Next prompt resumes working, and model capacity notice transitions to failed
	st, changed, _ = tr.OnHookEvent("UserPromptSubmit", "", "try again")
	if !changed || st != "working" {
		t.Fatalf("expected working on next prompt, got state=%q changed=%v", st, changed)
	}
	st, changed, _, _ = tr.OnOutput([]byte("■ Selected model is at capacity. Please try a different model.\r\n"), now.Add(3*time.Second))
	if !changed || st != "failed" {
		t.Fatalf("expected failed on capacity notice, got state=%q changed=%v", st, changed)
	}
}

func TestTurnCompletionRequiresCurrentRootTurn(t *testing.T) {
	var completed []Info
	m := NewManager(nil, func(event string, payload any) {
		if event == "terminal.turn_completed" {
			completed = append(completed, payload.(Info))
		}
	})
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running"}, activity: newActivityTracker("codex", "codex")}
	m.sessions["t"] = mt
	hook := func(event, turn, reply string) {
		m.ApplyHookEvent("t", AgentHook{Event: event, SessionID: "session", TurnID: turn, Reply: reply})
	}
	hook("UserPromptSubmit", "a", "")
	hook("Stop", "a", "reply A")
	hook("UserPromptSubmit", "b", "")
	if mt.info.LastPreview != "" {
		t.Fatal("new prompt retained previous reply")
	}
	hook("SessionStart", "", "")
	hook("UserPromptSubmit", "a", "")
	hook("Stop", "a", "late A")
	hook("Stop", "", "unknown")
	hook("PreToolUse", "b", "interim commentary")
	if mt.info.ActivityState != "working" || len(completed) != 1 || mt.info.LastPreview != "" {
		t.Fatalf("stale hook changed B: %+v", mt.info)
	}
	hook("Stop", "b", "")
	hook("Stop", "b", "duplicate")
	hook("PostToolUse", "b", "late")
	if len(completed) != 2 || completed[0].LastPreview != "reply A" || completed[1].LastPreview != "" || mt.info.ActivityState != "done" {
		t.Fatalf("bad completions: %+v", completed)
	}
	if m.ClaimCompletionToast("t", "session/a") || !m.ClaimCompletionToast("t", "session/b") || m.ClaimCompletionToast("t", "session/b") {
		t.Fatal("native notification must be claimed once, for B only")
	}
	hook("UserPromptSubmit", "c", "")
	hook("Interrupt", "c", "")
	hook("Stop", "c", "cancelled")
	if len(completed) != 2 || mt.info.ActivityState != "interrupted" {
		t.Fatal("cancelled turn completed")
	}
}

func TestAnonymousTurnNeedsCorroboration(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	info := Info{NativeSessionID: "s"}
	submit := AgentHook{SessionID: "s", Prompt: "prompt"}
	tr.acceptTurn(&info, submit, "userpromptsubmit")
	if _, ok := tr.acceptTurn(&info, AgentHook{SessionID: "s", TurnID: "A", RolloutPrompt: "different prompt"}, "stop"); ok {
		t.Fatal("accepted unrelated rollout")
	}
	if _, ok := tr.acceptTurn(&info, AgentHook{SessionID: "s", TurnID: "A", RolloutPrompt: "prompt"}, "stop"); !ok || info.ActivityTurnID != "s/A" {
		t.Fatal("missed verified rollout")
	}
	tr.acceptTurn(&info, AgentHook{SessionID: "s", Prompt: "another prompt"}, "preinvocation")
	idle := AgentHook{SessionID: "s", Prompt: "another prompt", ProviderIdle: true}
	if _, ok := tr.acceptTurn(&info, idle, "stop"); !ok {
		t.Fatal("missed idle conversation with matching prompt")
	}
	tr.acceptTurn(&info, submit, "preinvocation")
	if _, ok := tr.acceptTurn(&info, AgentHook{SessionID: "s", Prompt: "prompt", ProviderIdle: true}, "stop"); ok {
		t.Fatal("repeated prompt is ambiguous without a turn ID")
	}
}

func TestUncorroboratedSameSessionStopClearsWorkingWithoutNotification(t *testing.T) {
	var completed []Info
	m := NewManager(nil, func(event string, payload any) {
		if event == "terminal.turn_completed" {
			completed = append(completed, payload.(Info))
		}
	})
	mt := &ManagedTerminal{info: Info{ID: "agy1", Status: "running", NativeSessionID: "conv-1"}, activity: newActivityTracker("agy", "agy")}
	m.sessions["agy1"] = mt

	// First turn with prompt "ok"
	m.ApplyHookEvent("agy1", AgentHook{Event: "PreInvocation", SessionID: "conv-1", Prompt: "ok"})
	if mt.info.ActivityState != "working" {
		t.Fatalf("expected working, got %q", mt.info.ActivityState)
	}
	m.ApplyHookEvent("agy1", AgentHook{Event: "Stop", SessionID: "conv-1", Prompt: "ok", ProviderIdle: true})
	if mt.info.ActivityState != "done" || len(completed) != 1 {
		t.Fatalf("expected done + 1 notification, got state=%q completed=%d", mt.info.ActivityState, len(completed))
	}

	// Second turn repeating the same prompt "ok" (no TurnID): Stop must still clear working -> done
	// so the yellow spinner never gets stuck, while avoiding an unverified notification toast.
	m.ApplyHookEvent("agy1", AgentHook{Event: "PreInvocation", SessionID: "conv-1", Prompt: "ok"})
	if mt.info.ActivityState != "working" {
		t.Fatalf("expected working on repeated prompt, got %q", mt.info.ActivityState)
	}
	m.ApplyHookEvent("agy1", AgentHook{Event: "Stop", SessionID: "conv-1", Prompt: "ok", ProviderIdle: true})
	if mt.info.ActivityState != "done" {
		t.Fatalf("expected working cleared to done on same-session Stop, got %q", mt.info.ActivityState)
	}
	if len(completed) != 1 {
		t.Fatalf("expected unverified stop not to emit extra notification, got %d", len(completed))
	}
}
