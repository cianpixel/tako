package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/terminal"
)

func (s *Server) handleListAccounts(w http.ResponseWriter, r *http.Request) {
	items, err := s.Accounts.List(r.URL.Query().Get("provider"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleGetUsage(w http.ResponseWriter, r *http.Request) {
	if s.Usage == nil {
		writeErr(w, http.StatusNotImplemented, "USAGE_DISABLED", "Usage service not initialized")
		return
	}
	rangeFilter := r.URL.Query().Get("range")
	force := r.URL.Query().Get("refresh") == "true" || r.URL.Query().Get("refresh") == "1"
	snap, err := s.Usage.GetSnapshot(r.Context(), rangeFilter, force)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "USAGE_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleCreateCodexAccount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DisplayName string `json:"display_name"`
		DeviceAuth  bool   `json:"device_auth"`
		ClientID    string `json:"client_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	acc, err := s.Accounts.CreateManagedCodexAccount(r.Context(), body.DisplayName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "ACCOUNT_CREATE_FAILED", err.Error())
		return
	}
	loginCmd := "codex login"
	if body.DeviceAuth {
		loginCmd = "codex login --device-auth"
	}
	cwd, _ := os.UserHomeDir()
	trm, err := s.Terminals.Create(terminal.CreateRequest{
		AccountID:   &acc.ID,
		AccountName: acc.DisplayName,
		Title:       "Login: " + acc.DisplayName,
		Shell:       s.resolveDefaultShell(),
		Command:     loginCmd,
		CWD:         cwd,
		Env:         s.Accounts.CodexEnv(acc.HomePath),
		Cols:        100,
		Rows:        30,
		ClientID:    body.ClientID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "LOGIN_PTY_FAILED", err.Error())
		return
	}
	s.Events.Publish("account.changed", acc)
	writeJSON(w, http.StatusCreated, map[string]any{
		"account":           acc,
		"login_terminal_id": trm.ID,
		"terminal":          trm,
	})
}

func (s *Server) handleImportCodexHome(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DisplayName string `json:"display_name"`
		HomePath    string `json:"home_path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	acc, err := s.Accounts.ImportCodexHome(r.Context(), body.DisplayName, body.HomePath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "IMPORT_FAILED", err.Error())
		return
	}
	go func() { _ = s.History.ScanAllCodexAccounts(context.Background()) }()
	s.Events.Publish("account.changed", acc)
	writeJSON(w, http.StatusCreated, acc)
}

func (s *Server) handleSyncAntigravityAccount(w http.ResponseWriter, r *http.Request) {
	acc, err := s.Accounts.SyncActiveAntigravityAccount(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "AGY_SYNC_FAILED", err.Error())
		return
	}
	s.Events.Publish("account.changed", acc)
	writeJSON(w, http.StatusOK, map[string]any{"account": acc})
}

func (s *Server) handleAddAntigravityAccount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ClientID      string               `json:"client_id"`
		AgentSettings *agentLaunchSettings `json:"agent_settings"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	attempt, err := s.Accounts.BeginAntigravityLogin(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "AGY_PREPARE_LOGIN_FAILED", err.Error())
		return
	}
	cwd, _ := os.UserHomeDir()
	trm, err := s.Terminals.Create(terminal.CreateRequest{
		Title:    "Login: Antigravity",
		Shell:    s.resolveDefaultShell(),
		Command:  "agy login",
		Env:      attempt.Env,
		CWD:      cwd,
		Cols:     100,
		Rows:     30,
		ClientID: body.ClientID,
	})
	if err != nil {
		s.Accounts.EndAntigravityLogin(attempt)
		writeErr(w, http.StatusInternalServerError, "LOGIN_PTY_FAILED", err.Error())
		return
	}
	s.Events.Publish("account.changed", nil)
	go s.watchAntigravityLogin(trm.ID, attempt)
	writeJSON(w, http.StatusCreated, map[string]any{
		"login_terminal_id": trm.ID,
		"terminal":          trm,
	})
}

// Watch the credential store, checking once more after the login command exits.
func (s *Server) watchAntigravityLogin(terminalID string, attempt *accounts.AntigravityLoginAttempt) {
	defer s.Accounts.EndAntigravityLogin(attempt)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	failures := 0
	for {
		select {
		case <-ctx.Done():
			_ = s.Terminals.Kill(terminalID)
			s.Events.Publish("account.login.failed", map[string]string{"message": "Antigravity sign-in timed out. Your previous login was preserved."})
			return
		case <-ticker.C:
			acc, err := s.Accounts.CompleteAntigravityLogin(ctx, attempt)
			if acc != nil {
				s.Events.Publish("account.changed", acc)
				if err != nil {
					log.Printf("[antigravity] account saved; selection failed: %v", err)
					s.Events.Publish("account.login.failed", map[string]string{"message": "The new Antigravity account was saved, but the current login changed or could not be updated. Select the saved account to activate it."})
				}
				_ = s.Terminals.Kill(terminalID)
				return
			}
			if err != nil {
				failures++
				if failures >= 3 {
					log.Printf("[antigravity] sign-in could not be saved: %v", err)
					s.Events.Publish("account.login.failed", map[string]string{"message": "Antigravity sign-in could not be saved. Your previous login was preserved; check account storage and try again."})
					_ = s.Terminals.Kill(terminalID)
					return
				}
			} else {
				failures = 0
			}
			info, err := s.Terminals.Get(terminalID)
			if err != nil || info.Status != "running" {
				return
			}
		}
	}
}

func (s *Server) handleSwitchAntigravityAccount(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	acc, err := s.Accounts.SwitchAntigravityAccount(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "AGY_SWITCH_FAILED", err.Error())
		return
	}
	s.Events.Publish("account.changed", acc)
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleUpdateAccount(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		DisplayName     *string `json:"display_name"`
		IsGlobalDefault *bool   `json:"is_global_default"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	acc, err := s.Accounts.Update(id, body.DisplayName, body.IsGlobalDefault)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "NOT_FOUND", "Account not found")
			return
		}
		writeErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	s.Events.Publish("account.changed", acc)
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleCheckAccount(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	acc, err := s.Accounts.CheckStatus(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	go func() { _ = s.History.ScanAllCodexAccounts(context.Background()) }()
	s.Events.Publish("account.changed", acc)
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.Accounts.Delete(id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "NOT_FOUND", "Account not found")
		} else {
			writeErr(w, http.StatusInternalServerError, "ACCOUNT_REMOVE_FAILED", err.Error())
		}
		return
	}
	s.Events.Publish("account.changed", map[string]string{"id": id, "deleted": "true"})
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}
