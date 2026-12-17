package terminal

import (
	"crypto/sha256"
	"fmt"
	"strings"

	"github.com/google/uuid"
)

type AgentHook struct {
	Event, Tool, Prompt, Reply, RolloutPrompt, SessionID, TurnID string
	AgentID, TranscriptPath, Provider                            string
	ProviderIdle, StopStillBusy, HasLastUserInput                bool
	StepIdx                                                      *int
	ToolInputIsDaemon                                            bool
}

// acceptTurn serializes provider lifecycle events against the current root turn
// under the terminal mutex. Its results distinguish a new turn from an accepted update.
func (tr *activityTracker) acceptTurn(info *Info, h AgentHook, ev string) (bool, bool) {
	start := ev == "userpromptsubmit" || ev == "preinvocation"
	stop := ev == "stop" || ev == "agentturncomplete"
	activeWork := ev == "pretooluse" || ev == "posttooluse" || ev == "permissionrequest" || ev == "postinvocation"
	sid, tid := strings.TrimSpace(h.SessionID), strings.TrimSpace(h.TurnID)
	// Provider session IDs scope native turn IDs. A retired turn cannot be
	// reopened by a duplicate submit or a delayed tool/Stop hook.
	key := ""
	if tid != "" {
		key = sid + "/" + tid
	}
	if (ev == "preinvocation" && sid != "" && info.NativeSessionID != "" && sid != info.NativeSessionID && h.Prompt == "") ||
		(key != "" && tr.retiredTurns[key]) ||
		(!start && ev != "sessionstart" && sid != "" && info.NativeSessionID != "" && sid != info.NativeSessionID) {
		return false, false
	}
	if start {
		if key != "" && key == info.ActivityTurnID {
			return false, false
		}
		if info.ActivityTurnID != "" && !strings.HasPrefix(info.ActivityTurnID, "local/") {
			if tr.retiredTurns == nil {
				tr.retiredTurns = make(map[string]bool)
			}
			tr.retiredTurns[info.ActivityTurnID] = true
		}
		if key == "" {
			key = "local/" + uuid.NewString()
		}
		info.ActivityTurnID = key
		info.LastPreview = ""
		tr.promptIdentity = strings.TrimSpace(h.Prompt)
		if tr.seenPrompts == nil {
			tr.seenPrompts = make(map[[sha256.Size]byte]bool)
		}
		digest := sha256.Sum256([]byte(sid + "\x00" + tr.promptIdentity))
		tr.uniquePrompt = tr.promptIdentity != "" && !tr.seenPrompts[digest]
		tr.seenPrompts[digest] = true
		tr.turnClosed = false
	} else if activeWork && key != "" && key != info.ActivityTurnID {
		// Mirrors Orca's opensTurn: an autonomous continuation (/goal, /review) or missed
		// UserPromptSubmit can open a brand-new, non-retired native turn on its first tool hook.
		if info.ActivityTurnID != "" && !strings.HasPrefix(info.ActivityTurnID, "local/") {
			if tr.retiredTurns == nil {
				tr.retiredTurns = make(map[string]bool)
			}
			tr.retiredTurns[info.ActivityTurnID] = true
		}
		info.ActivityTurnID = key
		info.LastPreview = ""
		tr.promptIdentity = ""
		tr.uniquePrompt = false
		tr.turnClosed = false
		start = true
	} else if stop && key != "" && !tr.turnClosed && strings.HasPrefix(info.ActivityTurnID, "local/") &&
		tr.uniquePrompt && strings.TrimSpace(h.RolloutPrompt) == tr.promptIdentity && sid == info.NativeSessionID {
		// The submit arrived before its rollout row. The final transcript
		// now links that exact user message and final reply to a native turn.
		info.ActivityTurnID = key
	} else if (key != "" && key != info.ActivityTurnID) ||
		(tr.turnClosed && ev != "sessionstart") {
		return false, false
	}
	if stop || ev == "turnfailed" {
		identified := key != "" && sid != "" && info.ActivityTurnID == key
		// Some Antigravity versions identify a final Stop by its idle
		// conversation and last user input instead of a native turn ID.
		matchedIdle := h.ProviderIdle && sid != "" && sid == info.NativeSessionID &&
			tr.uniquePrompt && strings.TrimSpace(h.Prompt) == tr.promptIdentity
		if !identified && !matchedIdle {
			return false, false
		}
	}

	return start, true
}

func currentTurnIDFromActivityKey(activityTurnID string) string {
	if activityTurnID == "" || strings.HasPrefix(activityTurnID, "local/") {
		return ""
	}
	if idx := strings.IndexByte(activityTurnID, '/'); idx >= 0 {
		return activityTurnID[idx+1:]
	}
	return activityTurnID
}

// ClaimCompletionToast arbitrates Windows delivery when multiple clients observe the same turn.
func (m *Manager) ClaimCompletionToast(id, turn string) bool {
	m.mu.RLock()
	mt := m.sessions[id]
	m.mu.RUnlock()
	if mt == nil || turn == "" {
		return false
	}
	mt.mu.Lock()
	defer mt.mu.Unlock()
	if mt.info.Status != "running" || mt.info.ActivityState != "done" || mt.info.ActivityTurnID != turn || mt.nativeNotifiedTurn == turn {
		return false
	}
	mt.nativeNotifiedTurn = turn
	return true
}

// ClaimActivityToast prevents stale or duplicated permission/failure alerts across clients.
func (m *Manager) ClaimActivityToast(id, state string, revision uint64) bool {
	if state != "permission" && state != "failed" {
		return false
	}
	m.mu.RLock()
	mt := m.sessions[id]
	m.mu.RUnlock()
	if mt == nil {
		return false
	}
	mt.mu.Lock()
	defer mt.mu.Unlock()
	key := fmt.Sprintf("%s:%d", state, revision)
	if mt.info.Status != "running" || mt.info.ActivityState != state || mt.info.ActivityRevision != revision || mt.nativeNotifiedActivity == key {
		return false
	}
	mt.nativeNotifiedActivity = key
	return true
}
