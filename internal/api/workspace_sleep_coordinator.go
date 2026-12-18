package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/terminal"
)

type workspaceSleepState struct {
	CWD         string `json:"cwd"`
	Sleeping    bool   `json:"sleeping"`
	OperationID string `json:"operationId,omitempty"`
}

func (s *Server) writeWorkspaceSleepState(cwd string, sleeping bool, operationID string) error {
	key := sleepPathKey(cwd)
	if key == "" || len(cwd) > 4096 {
		return errors.New("invalid workspace path")
	}
	raw, err := json.Marshal(map[string]workspaceSleepState{key: {CWD: cwd, Sleeping: sleeping, OperationID: operationID}})
	if err != nil {
		return err
	}
	_, err = s.DB.MergeWorkspaceSleepStates(raw)
	if err == nil && s.Events != nil {
		s.Events.Publish("workspace.sleep_states.updated", nil)
	}
	return err
}

func (s *Server) handleWorkspaceSleepStates(w http.ResponseWriter, r *http.Request) {
	value, found, err := s.DB.GetSetting("workspace_sleep_states")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "WORKSPACE_SLEEP_STATE_FAILED", err.Error())
		return
	}
	if !found {
		value = json.RawMessage(`{}`)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": value})
}

func (s *Server) handleWorkspaceWake(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CWD string `json:"cwd"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&req) != nil || sleepPathKey(req.CWD) == "" || len(req.CWD) > 4096 {
		writeErr(w, http.StatusBadRequest, "INVALID_WORKSPACE_SLEEP", "Invalid workspace path")
		return
	}
	s.workspaceSleepCancelMu.Lock()
	if s.workspaceWakeGeneration == nil {
		s.workspaceWakeGeneration = make(map[string]uint64)
	}
	s.workspaceWakeGeneration[sleepPathKey(req.CWD)]++
	err := s.writeWorkspaceSleepState(req.CWD, false, "")
	s.workspaceSleepCancelMu.Unlock()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "WORKSPACE_SLEEP_STATE_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"sleeping": false})
}

// Cancellation is keyed by a client-generated operation ID, so a cancel
// that reaches the host before the sleep request is also honored.
func (s *Server) cancelWorkspaceSleep(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	s.workspaceSleepCancelMu.Lock()
	defer s.workspaceSleepCancelMu.Unlock()
	if s.workspaceSleepCancelled == nil {
		s.workspaceSleepCancelled = make(map[string]time.Time)
	}
	now := time.Now()
	for key, expires := range s.workspaceSleepCancelled {
		if now.After(expires) {
			delete(s.workspaceSleepCancelled, key)
		}
	}
	if len(s.workspaceSleepCancelled) >= 4096 {
		return false
	}
	s.workspaceSleepCancelled[id] = now.Add(10 * time.Minute)
	return true
}

func (s *Server) workspaceSleepWasCancelled(id string) bool {
	if id == "" {
		return false
	}
	s.workspaceSleepCancelMu.Lock()
	defer s.workspaceSleepCancelMu.Unlock()
	expires, ok := s.workspaceSleepCancelled[id]
	return ok && time.Now().Before(expires)
}

func (s *Server) handleCancelWorkspaceSleep(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OperationID string `json:"operationId"`
		CWD         string `json:"cwd"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil || !s.cancelWorkspaceSleep(req.OperationID) {
		writeErr(w, http.StatusBadRequest, "INVALID_WORKSPACE_SLEEP", "Invalid sleep operation")
		return
	}
	if key := sleepPathKey(req.CWD); key != "" {
		s.workspaceSleepCancelMu.Lock()
		value, _, err := s.DB.GetSetting("workspace_sleep_states")
		var states map[string]workspaceSleepState
		if err == nil && json.Unmarshal(value, &states) == nil && states[key].OperationID == req.OperationID {
			err = s.writeWorkspaceSleepState(req.CWD, false, "")
		}
		s.workspaceSleepCancelMu.Unlock()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "WORKSPACE_SLEEP_STATE_FAILED", err.Error())
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"cancelled": true})
}

func (s *Server) handleWorkspaceSleep(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CWD         string                          `json:"cwd"`
		Terminals   []string                        `json:"terminals"`
		Captures    map[string]*sleepingAgentRecord `json:"captures"`
		OperationID string                          `json:"operationId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, maxSettingPayloadBytes)).Decode(&req); err != nil || req.Captures == nil || len(req.OperationID) > 128 {
		writeErr(w, http.StatusBadRequest, "INVALID_WORKSPACE_SLEEP", "Invalid workspace sleep request")
		return
	}
	if err := validateSleepingAgentRecords(req.Captures); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_WORKSPACE_SLEEP", err.Error())
		return
	}
	for _, record := range req.Captures {
		if record == nil {
			writeErr(w, http.StatusBadRequest, "INVALID_WORKSPACE_SLEEP", "Recovery records cannot be null")
			return
		}
	}
	s.workspaceSleepCancelMu.Lock()
	wakeGeneration := s.workspaceWakeGeneration[sleepPathKey(req.CWD)]
	s.workspaceSleepCancelMu.Unlock()
	s.workspaceSleepMu.Lock()
	defer s.workspaceSleepMu.Unlock()
	if s.workspaceSleepWasCancelled(req.OperationID) {
		writeJSON(w, http.StatusOK, workspaceSleepResult{Closed: []string{}, Failure: "workspace was reopened"})
		return
	}
	result, err := executeWorkspaceSleep(workspaceSleepPorts{
		list: s.Terminals.List,
		close: func(id string) error {
			if s.workspaceSleepWasCancelled(req.OperationID) {
				return errors.New("workspace was reopened")
			}
			s.workspaceSleepCancelMu.Lock()
			reopened := s.workspaceWakeGeneration[sleepPathKey(req.CWD)] != wakeGeneration
			s.workspaceSleepCancelMu.Unlock()
			if reopened {
				return errors.New("workspace was reopened")
			}
			if err := r.Context().Err(); err != nil {
				return err
			}
			return s.Terminals.Kill(id)
		},
		save: func(records map[string]*sleepingAgentRecord) error {
			raw, err := json.Marshal(records)
			if err != nil {
				return err
			}
			_, err = s.DB.MergeSleepingAgents(raw)
			if err == nil && s.Events != nil {
				s.Events.Publish("workspace.sleeping_agents.updated", nil)
			}
			return err
		},
	}, req.CWD, req.Terminals, req.Captures)
	if err != nil {
		writeErr(w, http.StatusConflict, "WORKSPACE_SLEEP_FAILED", err.Error())
		return
	}
	if result.Failure == "" {
		for _, current := range s.Terminals.List() {
			if current.Status == "running" && sleepPathKey(current.CWD) == sleepPathKey(req.CWD) {
				result.Failure = "workspace terminals changed"
				break
			}
		}
		if result.Failure == "" {
			s.workspaceSleepCancelMu.Lock()
			expires, cancelled := s.workspaceSleepCancelled[req.OperationID]
			if s.workspaceWakeGeneration[sleepPathKey(req.CWD)] != wakeGeneration || (req.OperationID != "" && cancelled && time.Now().Before(expires)) {
				result.Failure = "workspace was reopened"
			} else if stateErr := s.writeWorkspaceSleepState(req.CWD, true, req.OperationID); stateErr != nil {
				result.Failure = "could not save workspace sleep state: " + stateErr.Error()
			}
			s.workspaceSleepCancelMu.Unlock()
		}
	}
	writeJSON(w, http.StatusOK, result)
}

// workspaceSleepPorts keeps capture persistence ahead of process termination.
// The caller supplies pane placement, which is owned by the requesting UI.
type workspaceSleepPorts struct {
	list  func() []terminal.Info
	save  func(map[string]*sleepingAgentRecord) error
	close func(string) error
}

type workspaceSleepResult struct {
	Closed  []string `json:"closed"`
	Failure string   `json:"failure,omitempty"`
}

func sleepPathKey(path string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}
	path = strings.ReplaceAll(path, "\\", "/")
	if strings.Trim(path, "/") == "" {
		return "/"
	}
	path = strings.TrimRight(path, "/")
	lower := strings.ToLower(path)
	for _, prefix := range []string{"//wsl$/", "//wsl.localhost/"} {
		if strings.HasPrefix(lower, prefix) {
			return "//wsl.localhost/" + path[len(prefix):]
		}
	}
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return strings.ToLower(path)
	}
	return path
}

// executeWorkspaceSleep checks the complete host snapshot before any writes or
// closes. A changed snapshot forces the caller to recapture pane identities.
func executeWorkspaceSleep(ports workspaceSleepPorts, cwd string, expected []string, captures map[string]*sleepingAgentRecord) (workspaceSleepResult, error) {
	result := workspaceSleepResult{Closed: []string{}}
	key := sleepPathKey(cwd)
	if key == "" || len(expected) > 1000 || len(captures) > 1000 {
		return result, errors.New("invalid workspace sleep request")
	}
	want := make(map[string]bool, len(expected))
	for _, id := range expected {
		if id == "" || want[id] {
			return result, errors.New("invalid terminal list")
		}
		want[id] = true
	}
	actual := make(map[string]terminal.Info)
	for _, term := range ports.list() {
		if term.Status == "running" && sleepPathKey(term.CWD) == key {
			actual[term.ID] = term
		}
	}
	if len(actual) != len(want) {
		return result, errors.New("workspace terminals changed")
	}
	for id := range actual {
		if !want[id] {
			return result, errors.New("workspace terminals changed")
		}
	}
	for id, term := range actual {
		if (term.NativeSessionID != "" || term.ResumedSessionID != nil) && captures[id] == nil {
			return result, fmt.Errorf("missing recovery record for terminal %s", id)
		}
	}
	for id, record := range captures {
		term, ok := actual[id]
		if !ok || record == nil || record.TerminalID != id || sleepPathKey(record.CWD) != key ||
			(record.Provider != "codex" && record.Provider != "antigravity") || (record.SessionID == "" && record.NativeSessionID == "") ||
			(term.AccountID != nil && record.AccountID != "" && *term.AccountID != record.AccountID) ||
			(term.ResumedSessionID != nil && *term.ResumedSessionID != "" && !strings.Contains(term.Command, "[CONTEXT HANDOFF") && record.SessionID != "" && *term.ResumedSessionID != record.SessionID) ||
			(term.NativeSessionID != "" && record.NativeSessionID != "" && term.NativeSessionID != record.NativeSessionID) {
			return result, fmt.Errorf("invalid recovery record for terminal %s", id)
		}
		record.ActivityState = term.ActivityState
	}
	if len(captures) != 0 {
		if err := ports.save(captures); err != nil {
			return result, fmt.Errorf("save recovery records: %w", err)
		}
	}
	ids := append([]string(nil), expected...)
	sort.Strings(ids)
	for _, id := range ids {
		// Another client may have started a terminal while the recovery records
		// were being persisted. Do not continue closing the older snapshot in
		// that case; the caller can refresh and recapture the full workspace.
		for _, current := range ports.list() {
			if current.Status == "running" && sleepPathKey(current.CWD) == key && !want[current.ID] {
				result.Failure = "workspace terminals changed"
				return result, nil
			}
		}
		if err := ports.close(id); err != nil {
			result.Failure = err.Error()
			return result, nil
		}
		result.Closed = append(result.Closed, id)
	}
	return result, nil
}
