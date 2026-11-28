package daemonrun

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestIdentifyCodexHookTurn(t *testing.T) {
	home := t.TempDir()
	t.Setenv("CODEX_HOME", home)
	dir := filepath.Join(home, "sessions")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "rollout-session.jsonl")
	rows := `{"type":"event_msg","payload":{"type":"task_started","turn_id":"B"}}
{"type":"event_msg","payload":{"type":"user_message","message":"prompt B"}}
{"type":"event_msg","payload":{"type":"agent_message","phase":"commentary","message":"working"}}
`
	check := func(event, prompt, reply, want string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(rows), 0600); err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(map[string]string{"hook_event_name": event, "session_id": "session", "transcript_path": path, "prompt": prompt, "last_assistant_message": reply})
		var got struct {
			Turn string `json:"turn_id"`
		}
		if err := json.Unmarshal(identifyCodexHookTurn(raw), &got); err != nil || got.Turn != want {
			t.Fatalf("%s: got %q, want %q: %v", event, got.Turn, want, err)
		}
	}
	check("UserPromptSubmit", "prompt B", "", "B")
	check("Stop", "", "working", "")
	rows += `{"type":"event_msg","payload":{"type":"agent_message","phase":"final_answer","message":"finished B"}}
`
	check("Stop", "", "old reply", "")
	check("Stop", "", "finished B", "B")
}
