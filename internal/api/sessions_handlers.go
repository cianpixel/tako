package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/tako-dev/tako/internal/accounts"
	"github.com/tako-dev/tako/internal/providers"
	"github.com/tako-dev/tako/internal/terminal"
)

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	items, err := s.History.List(q.Get("project_id"), q.Get("provider"), q.Get("account_id"), q.Get("q"), limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleSessionLog(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	entries, err := s.History.GetLog(id, offset, limit)
	if err != nil {
		writeErr(w, http.StatusNotFound, "LOG_UNAVAILABLE", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": entries})
}

func (s *Server) handleSessionResumeOptions(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	wsProjID := r.URL.Query().Get("workspace_project_id")
	opts, err := s.History.GetResumeOptions(id, wsProjID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, opts)
}

func (s *Server) buildResumeCommand(provider, nativeID string) string {
	permMode := "default"
	extraArgs := ""
	if s.DB != nil {
		if raw, ok, err := s.DB.GetSetting("app_settings"); err == nil && ok && len(raw) > 0 {
			var cfg struct {
				AgentPermissionMode string `json:"agentPermissionMode"`
				AgentConfigs        map[string]struct {
					PermissionMode string `json:"permissionMode"`
					ExtraArgs      string `json:"extraArgs"`
				} `json:"agentConfigs"`
			}
			if json.Unmarshal(raw, &cfg) == nil {
				if cfg.AgentPermissionMode == "auto-edit" || cfg.AgentPermissionMode == "full-access" {
					permMode = cfg.AgentPermissionMode
				}
				if ac, exists := cfg.AgentConfigs[provider]; exists {
					if ac.PermissionMode == "default" || ac.PermissionMode == "auto-edit" || ac.PermissionMode == "full-access" {
						permMode = ac.PermissionMode
					}
					extraArgs = strings.TrimSpace(ac.ExtraArgs)
				}
			}
		}
	}

	var parts []string
	if provider == "antigravity" {
		parts = append(parts, "agy")
		switch permMode {
		case "full-access":
			parts = append(parts, "--dangerously-skip-permissions")
		case "auto-edit":
			parts = append(parts, "--mode", "accept-edits")
		}
		if extraArgs != "" {
			parts = append(parts, extraArgs)
		}
		parts = append(parts, "--conversation", nativeID)
		return strings.Join(parts, " ")
	}

	parts = append(parts, "codex")
	switch permMode {
	case "full-access":
		parts = append(parts, "--dangerously-bypass-approvals-and-sandbox")
	case "auto-edit":
		parts = append(parts, "--full-auto")
	}
	if extraArgs != "" {
		parts = append(parts, extraArgs)
	}
	parts = append(parts, "resume", "--no-alt-screen", nativeID)
	return strings.Join(parts, " ")
}

func (s *Server) handleSessionResume(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		AccountID string `json:"account_id"`
		CWD       string `json:"cwd"`
		Cols      int    `json:"cols"`
		Rows      int    `json:"rows"`
		ClientID  string `json:"client_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}

	nativeID, provider, ownerAccID, sessCWD, title, sourcePath, err := s.History.GetSessionForResume(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Session not found")
		return
	}
	if provider == "antigravity" {
		cwd := body.CWD
		if cwd == "" {
			cwd = sessCWD
		}
		if cwd == "" {
			cwd, _ = os.UserHomeDir()
		}
		accName := "AGY Active"
		var accIDPtr *string
		if body.AccountID != "" && body.AccountID != "agy_global" {
			targetAcc, aerr := s.Accounts.Get(body.AccountID)
			if aerr != nil || targetAcc.Provider != "antigravity" {
				writeErr(w, http.StatusBadRequest, "ACCOUNT_NOT_FOUND", "Selected Antigravity account not found")
				return
			}
			// Wait for any in-flight quota probe to restore the host keyring, then check the REAL active email.
			providers.AntigravityKeyringMu.Lock()
			activeEmail := providers.ReadAntigravityIdentity().Email
			providers.AntigravityKeyringMu.Unlock()

			targetEmail := targetAcc.Email
			if targetEmail == "" {
				targetEmail = targetAcc.DisplayName
			}
			needsSwitch := !targetAcc.IsGlobalDefault ||
				activeEmail == "" ||
				(targetEmail != "" && !strings.EqualFold(activeEmail, targetEmail))
			if needsSwitch {
				if switched, serr := s.Accounts.SwitchAntigravityAccount(r.Context(), targetAcc.ID); serr != nil {
					writeErr(w, http.StatusInternalServerError, "SWITCH_FAILED", serr.Error())
					return
				} else if switched != nil {
					targetAcc = switched
				}
			}
			accIDCopy := targetAcc.ID
			accIDPtr = &accIDCopy
			accName = targetAcc.DisplayName
		} else {
			// Ensure no background quota probe is mid-swap before launching agy.
			providers.AntigravityKeyringMu.Lock()
			providers.AntigravityKeyringMu.Unlock()
		}
		// Prevent background quota probes from swapping the keyring while agy boots and reads auth.
		providers.MarkAntigravityLaunchCooldown(4 * time.Second)
		trm, err := s.Terminals.Create(terminal.CreateRequest{
			AccountID:        accIDPtr,
			AccountName:      accName,
			ResumedSessionID: &id,
			Title:            fmt.Sprintf("AGY Resume: %s", title),
			Command:          s.buildResumeCommand("antigravity", nativeID),
			CWD:              cwd,
			Cols:             body.Cols,
			Rows:             body.Rows,
			ClientID:         body.ClientID,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "RESUME_PTY_FAILED", err.Error())
			return
		}
		if accIDPtr != nil && *accIDPtr != "" {
			s.History.MarkResumed(id, *accIDPtr)
		}
		writeJSON(w, http.StatusCreated, trm)
		return
	}
	if provider != "codex" {
		writeErr(w, http.StatusBadRequest, "PROVIDER_UNSUPPORTED", "Native resume only verified for Codex and Antigravity")
		return
	}
	if _, statErr := os.Stat(sourcePath); statErr != nil {
		writeErr(w, http.StatusGone, "SOURCE_MISSING", "Native session file no longer exists on disk")
		return
	}
	if body.AccountID == "" {
		body.AccountID = ownerAccID
	}
	acc, err := s.Accounts.Get(body.AccountID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "ACCOUNT_NOT_FOUND", "Selected account not found")
		return
	}
	if body.AccountID != ownerAccID {
		ownerAcc, oErr := s.Accounts.Get(ownerAccID)
		if oErr != nil || !accounts.SharesCodexSessions(ownerAcc.HomePath, acc.HomePath) {
			writeErr(w, http.StatusConflict, "RESUME_ACCOUNT_MISMATCH", "Selected account belongs to a different CODEX_HOME than the original session â€” native resume across homes is not supported.")
			return
		}
	}
	cwd := body.CWD
	if cwd == "" {
		cwd = sessCWD
	}
	if cwd == "" {
		cwd, _ = os.UserHomeDir()
	}

	cmdStr := s.buildResumeCommand("codex", nativeID)
	trm, err := s.Terminals.Create(terminal.CreateRequest{
		AccountID:        &acc.ID,
		AccountName:      acc.DisplayName,
		ResumedSessionID: &id,
		Title:            fmt.Sprintf("Resume: %s", title),
		Command:          cmdStr,
		CWD:              cwd,
		Env:              providers.FilteredEnvWithCodexHome(acc.HomePath),
		Cols:             body.Cols,
		Rows:             body.Rows,
		ClientID:         body.ClientID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "RESUME_PTY_FAILED", err.Error())
		return
	}
	s.History.MarkResumed(id, acc.ID)
	writeJSON(w, http.StatusCreated, trm)
}

// handleSessionHandoff creates a brand-new session in the target account's CODEX_HOME
// seeded with a transparent Context Handoff summary (distinct from Native Resume).
func (s *Server) handleSessionHandoff(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		TargetAccountID string `json:"target_account_id"`
		CWD             string `json:"cwd"`
		Cols            int    `json:"cols"`
		Rows            int    `json:"rows"`
		ClientID        string `json:"client_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	summaryPrompt, title, sessCWD, ownerAccID, provider, err := s.History.BuildHandoffPrompt(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Source session not found")
		return
	}
	acc, err := s.Accounts.Get(body.TargetAccountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "ACCOUNT_NOT_FOUND", "Target account not found")
		return
	}
	cwd := body.CWD
	if cwd == "" {
		cwd = sessCWD
	}
	if cwd == "" {
		cwd, _ = os.UserHomeDir()
	}

	// Pass the handoff prompt safely as a single-line quoted initial prompt to `codex`
	singleLine := strings.ReplaceAll(strings.ReplaceAll(summaryPrompt, "\r\n", " | "), "\n", " | ")
	// Strip Unicode smart quotes / backticks / NULs so PowerShell cannot break out of single quotes
	singleLine = strings.NewReplacer(
		"\x00", "",
		"\u2018", "'",
		"\u2019", "'",
		"\u201a", "'",
		"\u201b", "'",
		"`", "",
	).Replace(singleLine)
	singleLine = strings.ReplaceAll(singleLine, `'`, `''`)
	cmdStr := fmt.Sprintf("codex --no-alt-screen '%s'", singleLine)

	trm, err := s.Terminals.Create(terminal.CreateRequest{
		AccountID:   &acc.ID,
		AccountName: acc.DisplayName,
		Title:       fmt.Sprintf("Handoff: %s", title),
		Command:     cmdStr,
		CWD:         cwd,
		Env:         providers.FilteredEnvWithCodexHome(acc.HomePath),
		Cols:        body.Cols,
		Rows:        body.Rows,
		ClientID:    body.ClientID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "HANDOFF_PTY_FAILED", err.Error())
		return
	}
	handoffID, _ := s.History.RecordHandoff(id, trm.ID, ownerAccID, acc.ID, provider, summaryPrompt)
	writeJSON(w, http.StatusCreated, map[string]any{
		"handoff_id": handoffID,
		"mode":       "context_handoff",
		"terminal":   trm,
	})
}

func (s *Server) handleRescanHistory(w http.ResponseWriter, r *http.Request) {
	if err := s.History.ScanAllCodexAccounts(r.Context()); err != nil {
		writeErr(w, http.StatusInternalServerError, "RESCAN_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

