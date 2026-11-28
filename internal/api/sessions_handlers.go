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

type agentLaunchSettings struct {
	AgentPermissionMode string `json:"agentPermissionMode"`
	AgentConfigs        map[string]struct {
		PermissionOverride string `json:"permissionOverride"`
		ExtraArgs          string `json:"extraArgs"`
	} `json:"agentConfigs"`
}

func (s *Server) resolveAgentPermissionMode(provider string, supplied *agentLaunchSettings) (permMode string, extraArgs string) {
	permMode = "default"
	var cfg *agentLaunchSettings
	// SQLite app_settings is the authoritative source of truth for agent permissions and extraArgs.
	if s.DB != nil {
		if raw, ok, err := s.DB.GetSetting("app_settings"); err == nil && ok && len(raw) > 0 {
			var stored agentLaunchSettings
			if json.Unmarshal(raw, &stored) == nil {
				cfg = &stored
			}
		}
	}
	if cfg == nil {
		cfg = supplied
	}
	if cfg != nil {
		if cfg.AgentPermissionMode == "auto-edit" || cfg.AgentPermissionMode == "full-access" {
			permMode = cfg.AgentPermissionMode
		}
		if ac, exists := cfg.AgentConfigs[provider]; exists {
			if ac.PermissionOverride == "default" || ac.PermissionOverride == "auto-edit" || ac.PermissionOverride == "full-access" {
				permMode = ac.PermissionOverride
			}
			extraArgs = strings.TrimSpace(ac.ExtraArgs)
		}
	}
	return permMode, extraArgs
}

// ensureAgentPermissionFlags authoritatively injects the configured permission flags and extraArgs
// from SQLite app_settings into codex / agy launch commands.
func (s *Server) ensureAgentPermissionFlags(cmd string) string {
	trimmed := strings.TrimSpace(cmd)
	if trimmed == "" {
		return cmd
	}
	lower := strings.ToLower(trimmed)

	if lower == "codex" || strings.HasPrefix(lower, "codex ") {
		if strings.HasPrefix(lower, "codex login") || strings.Contains(lower, "--help") || strings.Contains(lower, "--version") {
			return trimmed
		}
		permMode, extraArgs := s.resolveAgentPermissionMode("codex", nil)
		hasPermFlag := strings.Contains(lower, "--dangerously-bypass-approvals-and-sandbox") ||
			strings.Contains(lower, "--sandbox") ||
			strings.Contains(lower, "--ask-for-approval") ||
			strings.Contains(lower, "--full-auto")
		var inject []string
		if !hasPermFlag {
			switch permMode {
			case "full-access":
				inject = append(inject, "--dangerously-bypass-approvals-and-sandbox")
			case "auto-edit":
				inject = append(inject, "--sandbox", "workspace-write", "--ask-for-approval", "on-request")
			}
		}
		if extraArgs != "" && !strings.Contains(lower, strings.ToLower(extraArgs)) {
			inject = append(inject, extraArgs)
		}
		if len(inject) == 0 {
			return trimmed
		}
		rest := strings.TrimSpace(trimmed[len("codex"):])
		if rest == "" {
			return "codex " + strings.Join(inject, " ")
		}
		return "codex " + strings.Join(inject, " ") + " " + rest
	}

	if lower == "agy" || strings.HasPrefix(lower, "agy ") {
		if strings.HasPrefix(lower, "agy login") || strings.HasPrefix(lower, "agy auth") || strings.Contains(lower, "--help") || strings.Contains(lower, "--version") {
			return trimmed
		}
		permMode, extraArgs := s.resolveAgentPermissionMode("antigravity", nil)
		hasPermFlag := strings.Contains(lower, "--dangerously-skip-permissions") || strings.Contains(lower, "--mode ")
		var inject []string
		if !hasPermFlag {
			switch permMode {
			case "full-access":
				inject = append(inject, "--dangerously-skip-permissions")
			case "auto-edit":
				inject = append(inject, "--mode", "accept-edits")
			}
		}
		if extraArgs != "" && !strings.Contains(lower, strings.ToLower(extraArgs)) {
			inject = append(inject, extraArgs)
		}
		if len(inject) == 0 {
			return trimmed
		}
		rest := strings.TrimSpace(trimmed[len("agy"):])
		if rest == "" {
			return "agy " + strings.Join(inject, " ")
		}
		return "agy " + strings.Join(inject, " ") + " " + rest
	}

	return trimmed
}

func (s *Server) agentCommandPrefix(provider string, supplied *agentLaunchSettings) string {
	permMode, extraArgs := s.resolveAgentPermissionMode(provider, supplied)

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
		return strings.Join(parts, " ")
	}

	parts = append(parts, "codex")
	switch permMode {
	case "full-access":
		parts = append(parts, "--dangerously-bypass-approvals-and-sandbox")
	case "auto-edit":
		parts = append(parts, "--sandbox", "workspace-write", "--ask-for-approval", "on-request")
	}
	if extraArgs != "" {
		parts = append(parts, extraArgs)
	}
	return strings.Join(parts, " ")
}

func (s *Server) buildResumeCommand(provider, nativeID string, settings *agentLaunchSettings) string {
	prefix := s.agentCommandPrefix(provider, settings)
	if provider == "antigravity" {
		return prefix + " --conversation " + nativeID
	}
	return prefix + " resume --no-alt-screen " + nativeID
}

func (s *Server) handleSessionResume(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		AccountID     string               `json:"account_id"`
		CWD           string               `json:"cwd"`
		Cols          int                  `json:"cols"`
		Rows          int                  `json:"rows"`
		ClientID      string               `json:"client_id"`
		AgentSettings *agentLaunchSettings `json:"agent_settings"`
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
			Shell:            s.resolveDefaultShell(),
			Command:          s.buildResumeCommand("antigravity", nativeID, body.AgentSettings),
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

	cmdStr := s.buildResumeCommand("codex", nativeID, body.AgentSettings)
	trm, err := s.Terminals.Create(terminal.CreateRequest{
		AccountID:        &acc.ID,
		AccountName:      acc.DisplayName,
		ResumedSessionID: &id,
		Title:            fmt.Sprintf("Resume: %s", title),
		Shell:            s.resolveDefaultShell(),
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
		TargetAccountID string               `json:"target_account_id"`
		CWD             string               `json:"cwd"`
		Cols            int                  `json:"cols"`
		Rows            int                  `json:"rows"`
		ClientID        string               `json:"client_id"`
		AgentSettings   *agentLaunchSettings `json:"agent_settings"`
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
	cmdStr := fmt.Sprintf("%s --no-alt-screen '%s'", s.agentCommandPrefix("codex", body.AgentSettings), singleLine)

	trm, err := s.Terminals.Create(terminal.CreateRequest{
		AccountID:   &acc.ID,
		AccountName: acc.DisplayName,
		Title:       fmt.Sprintf("Handoff: %s", title),
		Shell:       s.resolveDefaultShell(),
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
