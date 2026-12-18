package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/config"
)

const maxSettingPayloadBytes = 2 << 20 // 2 MiB safety cap per setting payload

func isValidSettingKey(key string) bool {
	if key == "" || len(key) > 64 {
		return false
	}
	for _, r := range key {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' || r == '.' {
			continue
		}
		return false
	}
	return true
}

func (s *Server) handleListSettings(w http.ResponseWriter, r *http.Request) {
	items, err := s.DB.ListSettings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "SETTINGS_READ_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
	})
}

func (s *Server) handleActivityMarks(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		value, found, err := s.DB.GetSetting("activity_marks")
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "ACTIVITY_MARKS_READ_FAILED", err.Error())
			return
		}
		if !found {
			value = json.RawMessage(`{}`)
		}
		writeJSON(w, http.StatusOK, map[string]any{"marks": value})
		return
	}
	var patch map[string]map[string]json.RawMessage
	if err := json.NewDecoder(io.LimitReader(r.Body, maxSettingPayloadBytes)).Decode(&patch); err != nil || patch == nil || len(patch) > 1000 {
		writeErr(w, http.StatusBadRequest, "INVALID_ACTIVITY_MARKS", "Invalid activity marks")
		return
	}
	for key, mark := range patch {
		if len(key) == 0 || len(key) > 512 || len(mark) == 0 || len(mark) > 2 {
			writeErr(w, http.StatusBadRequest, "INVALID_ACTIVITY_MARKS", "Invalid activity mark")
			return
		}
		for name, raw := range mark {
			if name != "read" && name != "cleared" {
				writeErr(w, http.StatusBadRequest, "INVALID_ACTIVITY_MARKS", "Invalid activity mark field")
				return
			}
			if string(raw) != "true" && string(raw) != "false" {
				writeErr(w, http.StatusBadRequest, "INVALID_ACTIVITY_MARKS", "Activity marks must be boolean")
				return
			}
		}
	}
	raw, _ := json.Marshal(patch)
	value, err := s.DB.MergeActivityMarks(raw)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "ACTIVITY_MARKS_WRITE_FAILED", err.Error())
		return
	}
	if s.Events != nil {
		s.Events.Publish("activity.marks.updated", nil)
	}
	writeJSON(w, http.StatusOK, map[string]any{"marks": value})
}

func (s *Server) handleActivityHistory(w http.ResponseWriter, r *http.Request) {
	items, err := s.DB.ListActivityEvents()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "ACTIVITY_HISTORY_READ_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

type sleepingAgentRecord struct {
	TerminalID      string          `json:"terminalId"`
	CWD             string          `json:"cwd"`
	Title           string          `json:"title"`
	Provider        string          `json:"provider"`
	ActivityState   string          `json:"activityState,omitempty"`
	SessionID       string          `json:"sessionId,omitempty"`
	NativeSessionID string          `json:"nativeSessionId,omitempty"`
	AccountID       string          `json:"accountId,omitempty"`
	PanePeers       []string        `json:"panePeers,omitempty"`
	WasSplit        bool            `json:"wasSplit,omitempty"`
	PaneTree        json.RawMessage `json:"paneTree,omitempty"`
}

func validateSleepingAgentRecords(patch map[string]*sleepingAgentRecord) error {
	if patch == nil || len(patch) > 1000 {
		return errors.New("invalid sleeping agent records")
	}
	for id, record := range patch {
		if id == "" || len(id) > 128 {
			return errors.New("invalid terminal ID")
		}
		if record == nil {
			continue
		}
		switch record.ActivityState {
		case "", "idle", "working", "monitoring", "permission", "waiting", "blocked", "failed", "done", "interrupted", "unconfirmed", "unverifiable":
		default:
			return errors.New("invalid agent activity state")
		}
		if len(record.PanePeers) > 32 || len(record.PaneTree) > 32768 {
			return errors.New("pane layout too large")
		}
		for _, peer := range record.PanePeers {
			if peer == "" || len(peer) > 128 {
				return errors.New("invalid pane peer")
			}
		}
		if record.TerminalID != id || record.CWD == "" || len(record.CWD) > 4096 || len(record.Title) > 4096 || len(record.SessionID) > 512 || len(record.NativeSessionID) > 512 || len(record.AccountID) > 128 || (record.Provider != "codex" && record.Provider != "antigravity") || (record.SessionID == "" && record.NativeSessionID == "") {
			return errors.New("invalid agent session identity")
		}
	}
	return nil
}

func (s *Server) handleSleepingAgents(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		value, found, err := s.DB.GetSetting("sleeping_agents")
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "SLEEPING_AGENTS_READ_FAILED", err.Error())
			return
		}
		if !found {
			value = json.RawMessage(`{}`)
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": value})
		return
	}
	var patch map[string]*sleepingAgentRecord
	if err := json.NewDecoder(io.LimitReader(r.Body, maxSettingPayloadBytes)).Decode(&patch); err != nil || patch == nil || len(patch) > 1000 {
		writeErr(w, http.StatusBadRequest, "INVALID_SLEEPING_AGENTS", "Invalid sleeping agent records")
		return
	}
	if err := validateSleepingAgentRecords(patch); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_SLEEPING_AGENTS", err.Error())
		return
	}
	raw, _ := json.Marshal(patch)
	value, err := s.DB.MergeSleepingAgents(raw)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "SLEEPING_AGENTS_WRITE_FAILED", err.Error())
		return
	}
	if s.Events != nil {
		s.Events.Publish("workspace.sleeping_agents.updated", nil)
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": value})
}

func (s *Server) handlePutSetting(w http.ResponseWriter, r *http.Request) {
	key := strings.TrimSpace(r.PathValue("key"))
	if !isValidSettingKey(key) {
		writeErr(w, http.StatusBadRequest, "INVALID_KEY", "Invalid setting key")
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxSettingPayloadBytes+1))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "READ_FAILED", err.Error())
		return
	}
	if len(raw) > maxSettingPayloadBytes {
		writeErr(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "Setting payload exceeds 2 MiB limit")
		return
	}
	raw = []byte(strings.TrimSpace(string(raw)))
	if len(raw) == 0 || !json.Valid(raw) {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "Setting value must be valid JSON")
		return
	}
	if err := s.DB.SetSetting(key, json.RawMessage(raw)); err != nil {
		writeErr(w, http.StatusInternalServerError, "SETTINGS_WRITE_FAILED", err.Error())
		return
	}
	if key == "app_settings" {
		s.syncCodexHooksSetting()
	}
	if s.Events != nil {
		s.Events.Publish("settings.updated", map[string]string{"key": key})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"key":   key,
		"value": json.RawMessage(raw),
	})
}

func (s *Server) handleBatchSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items         map[string]json.RawMessage `json:"items"`
		OnlyIfMissing bool                       `json:"only_if_missing"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, maxSettingPayloadBytes*2))
	if err := dec.Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "Invalid batch settings payload")
		return
	}
	filtered := make(map[string]json.RawMessage, len(body.Items))
	for k, v := range body.Items {
		k = strings.TrimSpace(k)
		if !isValidSettingKey(k) || !json.Valid(v) {
			continue
		}
		filtered[k] = v
	}
	written, err := s.DB.SetSettingsBatch(filtered, body.OnlyIfMissing)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "SETTINGS_WRITE_FAILED", err.Error())
		return
	}
	if written > 0 {
		if _, hasAppSettings := filtered["app_settings"]; hasAppSettings {
			s.syncCodexHooksSetting()
		}
		if s.Events != nil {
			s.Events.Publish("settings.updated", map[string]any{"batch": true, "written": written})
		}
	}
	all, err := s.DB.ListSettings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "SETTINGS_READ_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"written": written,
		"items":   all,
	})
}

func (s *Server) syncCodexHooksSetting() {
	if s.DB != nil {
		lanEnabled := s.DB.IsLanAccessEnabled()
		if s.Auth != nil {
			s.Auth.SetAllowLAN(lanEnabled)
		}
		if s.lanApplyFn != nil {
			s.lanApplyFn(lanEnabled)
		}
		if s.Terminals != nil {
			if raw, ok, err := s.DB.GetSetting("app_settings"); err == nil && ok && len(raw) > 0 {
				var stored struct {
					MobileAutoRestoreFitMs *int64 `json:"mobileAutoRestoreFitMs"`
				}
				if json.Unmarshal(raw, &stored) == nil {
					s.Terminals.SetAutoRestoreFitMs(stored.MobileAutoRestoreFitMs)
				}
			}
		}
	}
	if s.Accounts == nil {
		return
	}
	if s.DB.IsAgentStatusHooksEnabled() {
		if paths, pErr := config.DefaultPaths(); pErr == nil {
			if hookCmd, hErr := accounts.EnsureCodexHookScript(paths.DataDir); hErr == nil && hookCmd != "" {
				s.Accounts.SetCodexHookCommand(hookCmd)
				go s.Accounts.InstallCodexHooksForAll(hookCmd)
			}
			go func(dir string) {
				_ = accounts.InstallAntigravityHooks(dir)
			}(paths.DataDir)
		}
		return
	}
	hookCmd := s.Accounts.CodexHookCommand()
	s.Accounts.SetCodexHookCommand("")
	go s.Accounts.UninstallCodexHooksForAll(hookCmd)
	go func() {
		_ = accounts.UninstallAntigravityHooks()
	}()
}
