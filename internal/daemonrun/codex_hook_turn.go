package daemonrun

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Older Codex hooks may omit turn_id. Only enrich an event when the local
// rollout independently identifies both the turn and this hook's message.
func identifyCodexHookTurn(payload []byte) []byte {
	var hook struct {
		Event   string `json:"hook_event_name"`
		Session string `json:"session_id"`
		Turn    string `json:"turn_id"`
		Child   string `json:"agent_id"`
		Path    string `json:"transcript_path"`
		Prompt  string `json:"prompt"`
		Reply   string `json:"last_assistant_message"`
	}
	if json.Unmarshal(payload, &hook) != nil || (hook.Turn != "" && hook.Event != "Stop") || hook.Child != "" || hook.Session == "" ||
		(hook.Event != "UserPromptSubmit" && hook.Event != "Stop") {
		return payload
	}
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		user, err := os.UserHomeDir()
		if err != nil {
			return payload
		}
		home = filepath.Join(user, ".codex")
	}
	root, err := filepath.EvalSymlinks(filepath.Join(home, "sessions"))
	if err != nil {
		return payload
	}
	path, err := filepath.EvalSymlinks(hook.Path)
	if err != nil {
		return payload
	}
	rel, err := filepath.Rel(root, path)
	if err != nil || !filepath.IsLocal(rel) || !strings.HasSuffix(filepath.Base(path), "-"+hook.Session+".jsonl") {
		return payload
	}
	f, err := os.Open(path)
	if err != nil {
		return payload
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil || !stat.Mode().IsRegular() {
		return payload
	}
	// Bounded lookup: if large tool output pushed the turn boundary outside
	// this window, leave the event unidentified instead of borrowing an ID.
	offset := max(int64(0), stat.Size()-(1<<20))
	data, err := io.ReadAll(io.NewSectionReader(f, offset, stat.Size()-offset))
	if err != nil {
		return payload
	}
	var turn, prompt, final string
	var ended bool
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		var row struct {
			Type    string `json:"type"`
			Payload struct {
				Type    string `json:"type"`
				Turn    string `json:"turn_id"`
				Phase   string `json:"phase"`
				Message string `json:"message"`
				Reply   string `json:"last_agent_message"`
			} `json:"payload"`
		}
		if json.Unmarshal(line, &row) != nil || row.Type != "event_msg" {
			continue
		}
		v := row.Payload
		switch v.Type {
		case "task_started", "turn_started":
			turn, prompt, final, ended = v.Turn, "", "", false
		case "user_message":
			prompt = v.Message
		case "agent_message":
			if v.Phase == "final_answer" {
				final = v.Message
			}
		case "task_complete", "turn_complete":
			if v.Turn == turn {
				ended = true
				if v.Reply != "" {
					final = v.Reply
				}
			}
		case "turn_aborted":
			turn = ""
		}
	}
	matches := hook.Event == "UserPromptSubmit" && !ended && final == "" && prompt != "" && prompt == hook.Prompt ||
		hook.Event == "Stop" && final != "" && final == hook.Reply
	if turn == "" || !matches || (hook.Turn != "" && hook.Turn != turn) {
		return payload
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(payload, &fields) != nil {
		return payload
	}
	fields["turn_id"], _ = json.Marshal(turn)
	if hook.Event == "Stop" && prompt != "" {
		fields["tako_rollout_prompt"], _ = json.Marshal(prompt)
	}
	encoded, err := json.Marshal(fields)
	if err != nil {
		return payload
	}
	return encoded
}
