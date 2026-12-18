package terminal

import (
	"os"
	"path/filepath"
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

func TestHookPromptTitlesReplaceGenericNamesButRespectCustomNames(t *testing.T) {
	for _, tc := range []struct{ initial, want string }{
		{"Codex", "Fix login"}, {"PowerShell", "Fix login"}, {"My terminal", "My terminal"},
	} {
		t.Run(tc.initial, func(t *testing.T) {
			m := NewManager(nil, nil)
			term := &ManagedTerminal{info: Info{ID: "term", Status: "running", Title: tc.initial}, activity: newActivityTracker("codex", tc.initial)}
			m.sessions["term"] = term
			m.ApplyHookEvent("term", AgentHook{Event: "UserPromptSubmit", SessionID: "s", TurnID: "t", Prompt: "Fix login"})
			if term.info.Title != tc.want {
				t.Fatalf("title = %q, want %q", term.info.Title, tc.want)
			}
		})
	}
}

func TestOSCTitlesSurviveSplitPTYReads(t *testing.T) {
	for _, tc := range []struct {
		name  string
		parts []string
		want  string
	}{
		{"split-prefix", []string{"\x1b", "]2", ";Fix ", "login\x07"}, "Fix login"},
		{"split-st", []string{"\x1b]0;Review code\x1b", "\\"}, "Review code"},
		{"unicode", []string{"\x1b]2;", "T\xc4", "\x83ng ti\xe1\xba\xbfng Vi\xe1\xbb\x87t\x07"}, "Tăng tiếng Việt"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tr := newActivityTracker("codex", "codex")
			var title string
			for _, part := range tc.parts {
				_, _, _, title = tr.OnOutput([]byte(part), time.Now())
			}
			if title != tc.want {
				t.Fatalf("title = %q, want %q", title, tc.want)
			}
		})
	}
}

func TestClaimActivityToastRequiresCurrentRevision(t *testing.T) {
	m := NewManager(nil, nil)
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", ActivityState: "permission", ActivityRevision: 4}}
	m.sessions["t"] = mt
	if m.ClaimActivityToast("t", "permission", 3) {
		t.Fatal("stale revision accepted")
	}
	if !m.ClaimActivityToast("t", "permission", 4) {
		t.Fatal("current revision rejected")
	}
	if m.ClaimActivityToast("t", "permission", 4) {
		t.Fatal("duplicate accepted")
	}
	mt.info.ActivityRevision++
	if !m.ClaimActivityToast("t", "permission", 5) {
		t.Fatal("new request rejected")
	}
	mt.info.ActivityState = "working"
	if m.ClaimActivityToast("t", "permission", 5) {
		t.Fatal("answered request accepted")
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

func TestHookAuthoritativeNeverScrapesRawPTYTextForFailed(t *testing.T) {
	now := time.Now()
	tr := newActivityTracker("codex", "codex")

	// 1. Hook puts tracker into hookAuthoritative + working
	st, changed, _ := tr.OnHookEvent("UserPromptSubmit", "", "Tiếp tục")
	if !changed || st != "working" {
		t.Fatalf("expected working, got state=%q changed=%v", st, changed)
	}

	// 2. Printing Playwright error-context.md, OTP rate-limit docs, quota strings, and
	// "Waiting for background terminal" in PTY stdout must NEVER flip working -> failed!
	noisyChunks := [][]byte{
		[]byte("Get-Content test-results/publication-Premium/error-context.md\r\nError: rate limit exceeded (429 Too Many Requests)\r\n"),
		[]byte("\x1b[31m■ You've hit your usage limit. Try again at 5:00 PM.\x1b[0m\r\n"),
		[]byte("⚠ quota exceeded / insufficient_quota / out of credits in docs/research/bo-sung-invio.md\r\n"),
		[]byte("• Waiting for background terminal (17m 24s • esc to interrupt) · 3 background terminals running\r\n  └ npx playwright test\r\n"),
	}
	for i, chunk := range noisyChunks {
		st, changed, _, _ = tr.OnOutput(chunk, now.Add(time.Duration(i+1)*time.Second))
		if changed || st != "working" {
			t.Fatalf("chunk %d falsely mutated state to %q (changed=%v)", i, st, changed)
		}
	}

	// 3. Normal Stop hook cleanly transitions to done (never poisoned by earlier PTY output)
	st, changed, _ = tr.OnHookEvent("Stop", "", "")
	if !changed || st != "done" {
		t.Fatalf("expected done on Stop after background terminal wait, got state=%q changed=%v", st, changed)
	}
}

func TestCodexRolloutJsonlDrivesFailedInterruptedAndMissingStop(t *testing.T) {
	dir := t.TempDir()
	rolloutPath := filepath.Join(dir, "rollout-2026-12-02-sess1.jsonl")
	if err := os.WriteFile(rolloutPath, []byte{}, 0o600); err != nil {
		t.Fatal(err)
	}

	var completed []Info
	m := NewManager(nil, func(event string, payload any) {
		if event == "terminal.turn_completed" {
			completed = append(completed, payload.(Info))
		}
	})
	mt := &ManagedTerminal{
		info:     Info{ID: "c1", Status: "running", Title: "codex"},
		activity: newActivityTracker("codex", "codex"),
	}
	m.sessions["c1"] = mt
	defer func() {
		mt.mu.Lock()
		mt.info.Status = "exited"
		if mt.rolloutPollWake != nil {
			select {
			case mt.rolloutPollWake <- struct{}{}:
			default:
			}
		}
		mt.mu.Unlock()
	}()

	// 1. Turn T1 aborts with error in rollout .jsonl WITHOUT firing a Stop hook -> transitions to "failed"
	appendRollout := func(line string) {
		t.Helper()
		f, err := os.OpenFile(rolloutPath, os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		_, err = f.WriteString(line + "\n")
		_ = f.Close()
		if err != nil {
			t.Fatal(err)
		}
	}

	appendRollout(`{"type":"event_msg","payload":{"type":"task_started","turn_id":"T1"}}`)
	m.ApplyHookEvent("c1", AgentHook{
		Event: "UserPromptSubmit", SessionID: "sess1", TurnID: "T1",
		Prompt: "run tests", TranscriptPath: rolloutPath,
	})
	if mt.info.ActivityState != "working" {
		t.Fatalf("expected working, got %q", mt.info.ActivityState)
	}

	appendRollout(`{"type":"event_msg","payload":{"type":"task_complete","turn_id":"T1","error":{"message":"You've hit your usage limit"}}}`)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mt.mu.Lock()
		st := mt.info.ActivityState
		mt.mu.Unlock()
		if st == "failed" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	mt.mu.Lock()
	if mt.info.ActivityState != "failed" {
		t.Fatalf("expected rollout error to transition state to failed, got %q", mt.info.ActivityState)
	}
	mt.mu.Unlock()

	// 2. Turn T2 is interrupted in rollout .jsonl (turn_aborted: interrupted) -> transitions to "interrupted"
	appendRollout(`{"type":"event_msg","payload":{"type":"task_started","turn_id":"T2"}}`)
	m.ApplyHookEvent("c1", AgentHook{
		Event: "UserPromptSubmit", SessionID: "sess1", TurnID: "T2",
		Prompt: "refactor", TranscriptPath: rolloutPath,
	})
	appendRollout(`{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"T2","reason":"interrupted"}}`)
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mt.mu.Lock()
		st := mt.info.ActivityState
		mt.mu.Unlock()
		if st == "interrupted" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	mt.mu.Lock()
	if mt.info.ActivityState != "interrupted" {
		t.Fatalf("expected rollout turn_aborted to transition state to interrupted, got %q", mt.info.ActivityState)
	}
	mt.mu.Unlock()
	if len(completed) != 0 {
		t.Fatalf("failed/interrupted turns must not emit turn_completed, got %d", len(completed))
	}
}

func TestSubagentAndAntigravityMonitoringHold(t *testing.T) {
	m := NewManager(nil, nil)

	// 1. Codex subagent holds parent open as "working" until SubagentStop
	codexTerm := &ManagedTerminal{
		info:     Info{ID: "cx", Status: "running", Title: "codex"},
		activity: newActivityTracker("codex", "codex"),
	}
	m.sessions["cx"] = codexTerm
	m.ApplyHookEvent("cx", AgentHook{Event: "UserPromptSubmit", SessionID: "s1", TurnID: "t1", Prompt: "delegate"})
	m.ApplyHookEvent("cx", AgentHook{Event: "SubagentStart", SessionID: "s1", AgentID: "sub-1"})
	// Create dummy child rollout path check won't expire within 60s grace
	m.ApplyHookEvent("cx", AgentHook{Event: "Stop", SessionID: "s1", TurnID: "t1"})
	// Note: without a parent rollout tracking children, Orca clears hook-only subagents on root Stop
	// unless tracked in rollout; verify SubagentStart before Stop during active child:
	codexTerm.activity.codexRollout.children["sub-2"] = &codexTrackedChild{startedAt: time.Now()}
	m.ApplyHookEvent("cx", AgentHook{Event: "UserPromptSubmit", SessionID: "s1", TurnID: "t2", Prompt: "delegate 2"})
	m.ApplyHookEvent("cx", AgentHook{Event: "SubagentStart", SessionID: "s1", AgentID: "sub-2"})
	m.ApplyHookEvent("cx", AgentHook{Event: "Stop", SessionID: "s1", TurnID: "t2"})
	if codexTerm.info.ActivityState != "working" {
		t.Fatalf("expected live transcript subagent to hold state at working, got %q", codexTerm.info.ActivityState)
	}
	m.ApplyHookEvent("cx", AgentHook{Event: "SubagentStop", SessionID: "s1", AgentID: "sub-2"})
	if codexTerm.info.ActivityState != "done" {
		t.Fatalf("expected done after SubagentStop, got %q", codexTerm.info.ActivityState)
	}

	// 2. Antigravity busy Stop (fullyIdle=false) with active non-daemon run_command -> "monitoring"
	agyTerm := &ManagedTerminal{
		info:     Info{ID: "ag", Status: "running", Title: "agy"},
		activity: newActivityTracker("agy", "agy"),
	}
	m.sessions["ag"] = agyTerm
	step := 4
	m.ApplyHookEvent("ag", AgentHook{Event: "PreInvocation", Provider: "antigravity", SessionID: "conv-a", Prompt: "test"})
	m.ApplyHookEvent("ag", AgentHook{Event: "PreToolUse", Provider: "antigravity", SessionID: "conv-a", Tool: "run_command", StepIdx: &step})
	m.ApplyHookEvent("ag", AgentHook{Event: "Stop", Provider: "antigravity", SessionID: "conv-a", StopStillBusy: true})
	if agyTerm.info.ActivityState != "monitoring" {
		t.Fatalf("expected monitoring while background run_command holds busy Stop, got %q", agyTerm.info.ActivityState)
	}
	m.ApplyHookEvent("ag", AgentHook{Event: "PostToolUse", Provider: "antigravity", SessionID: "conv-a", Tool: "run_command", StepIdx: &step})
	m.ApplyHookEvent("ag", AgentHook{Event: "Stop", Provider: "antigravity", SessionID: "conv-a", Prompt: "test", ProviderIdle: true, TranscriptPath: "/tmp/t.jsonl"})
	if agyTerm.info.ActivityState != "done" {
		t.Fatalf("expected done after final idle Stop, got %q", agyTerm.info.ActivityState)
	}
	// Trailing bookkeeping PostToolUse on completed transcript must be ignored
	m.ApplyHookEvent("ag", AgentHook{Event: "PostToolUse", Provider: "antigravity", SessionID: "conv-a", TranscriptPath: "/tmp/t.jsonl"})
	if agyTerm.info.ActivityState != "done" {
		t.Fatalf("expected trailing PostToolUse on completed transcript ignored, got %q", agyTerm.info.ActivityState)
	}
}

func TestSubagentProjectionPublishesWhileParentRemainsWorking(t *testing.T) {
	var updates []Info
	m := NewManager(nil, func(event string, payload any) {
		if event == "terminal.activity" {
			updates = append(updates, payload.(Info))
		}
	})
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", Title: "codex"}, activity: newActivityTracker("codex", "codex")}
	m.sessions["t"] = mt
	m.ApplyHookEvent("t", AgentHook{Event: "UserPromptSubmit", SessionID: "s", TurnID: "turn", Prompt: "work"})
	m.ApplyHookEvent("t", AgentHook{Event: "SubagentStart", SessionID: "s", AgentID: "child"})
	if len(updates) < 2 || len(updates[len(updates)-1].ActivityChildren) != 1 || updates[len(updates)-1].ActivityChildren[0].ID != "child" {
		t.Fatalf("missing child update: %+v", updates)
	}
	m.ApplyHookEvent("t", AgentHook{Event: "SubagentStop", SessionID: "s", AgentID: "child"})
	if got := updates[len(updates)-1].ActivityChildren; len(got) != 0 {
		t.Fatalf("stopped child remains: %+v", got)
	}
}

func TestAntigravitySubagentPermissionAppearsOnParent(t *testing.T) {
	m := NewManager(nil, nil)
	mt := &ManagedTerminal{info: Info{ID: "t", Status: "running", Title: "agy"}, activity: newActivityTracker("agy", "agy")}
	m.sessions["t"] = mt
	m.ApplyHookEvent("t", AgentHook{Provider: "antigravity", Event: "PreInvocation", SessionID: "parent", Prompt: "work"})
	m.ApplyHookEvent("t", AgentHook{Provider: "antigravity", Event: "PreToolUse", SessionID: "parent", Tool: "invoke_subagent"})
	m.ApplyHookEvent("t", AgentHook{Provider: "antigravity", Event: "PermissionRequest", SessionID: "child"})
	if mt.info.ActivityState != "permission" || len(mt.info.ActivityChildren) != 1 || mt.info.ActivityChildren[0].State != "permission" {
		t.Fatalf("missing child permission: %+v", mt.info)
	}
	m.ApplyHookEvent("t", AgentHook{Provider: "antigravity", Event: "Stop", SessionID: "child"})
	if len(mt.info.ActivityChildren) != 0 {
		t.Fatalf("stopped child remains: %+v", mt.info.ActivityChildren)
	}
}

func TestCompletedVerdictSurvivesInputUntilNextTurn(t *testing.T) {
	tr := newActivityTracker("agy", "")
	tr.OnHookEvent("stop", "", "")
	state, changed, _ := tr.OnInput([]byte("\r"), time.Now())
	if state != "done" || changed {
		t.Fatalf("input discarded completed verdict: %q %v", state, changed)
	}
	state, _, _ = tr.OnHookEvent("preinvocation", "", "")
	if state != "working" {
		t.Fatalf("next turn did not start: %q", state)
	}
}

func TestOSC7501BlockedKinds(t *testing.T) {
	for _, tc := range []struct{ report, want string }{
		{"state=blocked", "blocked"},
		{"state=blocked:kind=question", "waiting"},
		{"state=blocked:kind=permission", "permission"},
	} {
		t.Run(tc.want, func(t *testing.T) {
			tr := newActivityTracker("codex", "")
			state, changed, _, _ := tr.OnOutput([]byte("\x1b]7501;"+tc.report+"\x07"), time.Now())
			if !changed || state != tc.want {
				t.Fatalf("got %q (changed=%v), want %q", state, changed, tc.want)
			}
		})
	}
}

func TestOSC7501YieldsToActiveHooksUntilSilenceFallback(t *testing.T) {
	tr := newActivityTracker("codex", "codex")
	t0 := time.Now()
	tr.OnHookEvent("UserPromptSubmit", "", "hello")
	tr.lastHookAt = t0

	// Active hook (< 2m old) overrides OSC 7501 done/error reports
	st, changed, _, _ := tr.OnOutput([]byte("\x1b]7501;state=error\x07"), t0.Add(30*time.Second))
	if changed || st != "working" {
		t.Fatalf("expected OSC 7501 to yield to fresh hook, got state=%q changed=%v", st, changed)
	}

	// After 2m of hook silence, OSC 7501 fallback is accepted
	st, changed, _, _ = tr.OnOutput([]byte("\x1b]7501;state=done\x1b\\"), t0.Add(3*time.Minute))
	if !changed || st != "done" {
		t.Fatalf("expected OSC 7501 done accepted after 2m hook silence, got state=%q changed=%v", st, changed)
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
