package terminal

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRolloutCompletionConsumedByRejectedHookStillSettles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	if err := os.WriteFile(path, []byte(`{"type":"event_msg","payload":{"type":"task_started","turn_id":"turn-1"}}`+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	m := NewManager(nil, nil)
	mt := &ManagedTerminal{info: Info{ID: "terminal", Status: "running", Title: "codex"}, activity: newActivityTracker("codex", "codex"), rolloutWatcherStarted: true}
	m.sessions["terminal"] = mt
	m.ApplyHookEvent("terminal", AgentHook{Event: "UserPromptSubmit", SessionID: "session", TurnID: "turn-1", Prompt: "work", TranscriptPath: path})
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = file.WriteString(`{"type":"event_msg","payload":{"type":"task_complete","turn_id":"turn-1","last_agent_message":"finished"}}` + "\n")
	_ = file.Close()
	if err != nil {
		t.Fatal(err)
	}
	// Missing turn identity means the hook is intentionally rejected, but its
	// prefetch already advanced the shared cursor over the completion record.
	if _, accepted := m.ApplyHookEvent("terminal", AgentHook{Event: "Stop", SessionID: "session", TranscriptPath: path}); accepted {
		t.Fatal("expected unidentified Stop to be rejected")
	}
	mt.mu.Lock()
	if mt.activity.codexRollout.turnEnd("turn-1") != "completed" {
		mt.mu.Unlock()
		t.Fatal("completion was not prefetched")
	}
	if mt.activity.pendingRolloutCompleteTurn != "" {
		mt.mu.Unlock()
		t.Fatal("test must start before any completion reconciliation")
	}
	mt.rolloutWatcherStarted = false
	m.startCodexRolloutWatcherLocked("terminal", mt)
	m.signalCodexRolloutPollLocked(mt)
	mt.mu.Unlock()
	defer func() { mt.mu.Lock(); mt.info.Status = "exited"; m.signalCodexRolloutPollLocked(mt); mt.mu.Unlock() }()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mt.mu.Lock()
		state, preview := mt.info.ActivityState, mt.info.LastPreview
		mt.mu.Unlock()
		if state == "done" {
			if preview != "finished" {
				t.Fatalf("lost final reply: %q", preview)
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	mt.mu.Lock()
	defer mt.mu.Unlock()
	t.Fatalf("terminal stuck in %q after completion had already been read", mt.info.ActivityState)
}
