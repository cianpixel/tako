package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/terminal"
	"github.com/coder/websocket"
)

func (s *Server) handleRenameTerminal(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Title string `json:"title"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Title) == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "title is required")
		return
	}
	info, err := s.Terminals.Rename(id, strings.TrimSpace(body.Title))
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func sanitizeUploadFilename(name, contentType string) string {
	base := filepath.Base(strings.ReplaceAll(strings.TrimSpace(name), "\\", "/"))
	if base == "" || base == "." || base == "/" {
		base = "attachment"
	}
	var b strings.Builder
	for _, r := range base {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_':
			b.WriteRune(r)
		case r == ' ':
			b.WriteRune('_')
		default:
			b.WriteRune('_')
		}
	}
	cleaned := strings.Trim(b.String(), "._")
	if cleaned == "" {
		cleaned = "attachment"
	}
	if len(cleaned) > 96 {
		ext := filepath.Ext(cleaned)
		stem := strings.TrimSuffix(cleaned, ext)
		if len(stem) > 80 {
			stem = stem[:80]
		}
		cleaned = stem + ext
	}
	if filepath.Ext(cleaned) == "" && contentType != "" {
		if exts, err := mime.ExtensionsByType(contentType); err == nil && len(exts) > 0 {
			cleaned += exts[0]
		}
	}
	return cleaned
}

func (s *Server) handleUploadTerminalFiles(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.Terminals.Get(id); err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}

	const maxUploadBytes = 32 << 20 // 32 MiB per request
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_UPLOAD", "failed to parse uploaded files (max 32 MB)")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	headers := r.MultipartForm.File["files"]
	if len(headers) == 0 {
		headers = r.MultipartForm.File["file"]
	}
	if len(headers) == 0 {
		writeErr(w, http.StatusBadRequest, "NO_FILES", "no files provided")
		return
	}

	shortID := id
	if len(shortID) > 12 {
		shortID = shortID[:12]
	}
	uploadDir := filepath.Join(os.TempDir(), "tako-uploads", shortID)
	if err := os.MkdirAll(uploadDir, 0o755); err != nil {
		writeErr(w, http.StatusInternalServerError, "UPLOAD_DIR_FAILED", err.Error())
		return
	}

	type uploadedItem struct {
		Name string `json:"name"`
		Path string `json:"path"`
		Size int64  `json:"size"`
		Mime string `json:"mime"`
	}
	items := make([]uploadedItem, 0, len(headers))
	ts := time.Now().UnixMilli()

	for idx, fh := range headers {
		src, err := fh.Open()
		if err != nil {
			writeErr(w, http.StatusBadRequest, "FILE_OPEN_FAILED", err.Error())
			return
		}
		ct := fh.Header.Get("Content-Type")
		safeName := sanitizeUploadFilename(fh.Filename, ct)
		dstPath := filepath.Join(uploadDir, fmt.Sprintf("%d-%d-%s", ts, idx, safeName))
		dst, err := os.Create(dstPath)
		if err != nil {
			_ = src.Close()
			writeErr(w, http.StatusInternalServerError, "FILE_CREATE_FAILED", err.Error())
			return
		}
		written, copyErr := io.Copy(dst, src)
		closeErr := dst.Close()
		_ = src.Close()
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(dstPath)
			writeErr(w, http.StatusInternalServerError, "FILE_WRITE_FAILED", "failed to save uploaded file")
			return
		}
		items = append(items, uploadedItem{
			Name: fh.Filename,
			Path: dstPath,
			Size: written,
			Mime: ct,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleListTerminals(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"items": s.Terminals.List()})
}

func (s *Server) resolveDefaultShell() string {
	if s.DB == nil {
		return ""
	}
	raw, ok, err := s.DB.GetSetting("app_settings")
	if err != nil || !ok || len(raw) == 0 {
		return ""
	}
	var stored struct {
		DefaultShell string `json:"defaultShell"`
	}
	if json.Unmarshal(raw, &stored) == nil {
		return compatibleDefaultShell(strings.TrimSpace(stored.DefaultShell))
	}
	return ""
}

func compatibleDefaultShell(shell string) string {
	if strings.EqualFold(shell, "system") || (runtime.GOOS != "windows" && (strings.EqualFold(shell, "powershell") || strings.EqualFold(shell, "cmd"))) {
		return ""
	}
	if runtime.GOOS == "windows" && (shell == "bash" || shell == "zsh") {
		return ""
	}
	return shell
}

// resolveCodexAccountForCWD resolves the authoritative Codex account from SQLite in priority order:
// explicit account -> worktree_meta account -> matching project default -> global default Codex account.
// If a higher-priority ID points to a deleted account, it falls through gracefully to the next tier.
func (s *Server) resolveCodexAccountForCWD(cwd string, explicitAccID *string, prjDefaultAccID *string) *accounts.Account {
	if s.Accounts == nil {
		return nil
	}
	tryGet := func(id string) *accounts.Account {
		id = strings.TrimSpace(id)
		if id == "" {
			return nil
		}
		if acc, err := s.Accounts.Get(id); err == nil && acc != nil {
			return acc
		}
		return nil
	}
	if explicitAccID != nil {
		if acc := tryGet(*explicitAccID); acc != nil {
			return acc
		}
	}
	if s.DB != nil && strings.TrimSpace(cwd) != "" {
		if wtAccID := s.DB.GetWorktreeCodexAccountID(cwd); wtAccID != "" {
			if acc := tryGet(wtAccID); acc != nil {
				return acc
			}
		}
	}
	if prjDefaultAccID != nil {
		if acc := tryGet(*prjDefaultAccID); acc != nil {
			return acc
		}
	} else if s.Projects != nil && strings.TrimSpace(cwd) != "" {
		if projs, err := s.Projects.List(); err == nil {
			cleanCwd := filesystemKey(filepath.Clean(cwd))
			bestLen := -1
			var bestAccID string
			for _, p := range projs {
				if p.DefaultCodexAccountID == nil || strings.TrimSpace(*p.DefaultCodexAccountID) == "" {
					continue
				}
				cleanRoot := filesystemKey(filepath.Clean(p.CanonicalPath))
				if cleanCwd == cleanRoot || strings.HasPrefix(cleanCwd, cleanRoot+string(filepath.Separator)) {
					if len(cleanRoot) > bestLen {
						bestLen = len(cleanRoot)
						bestAccID = *p.DefaultCodexAccountID
					}
				}
			}
			if acc := tryGet(bestAccID); acc != nil {
				return acc
			}
		}
	}
	if defAcc, err := s.Accounts.GetGlobalDefault("codex"); err == nil && defAcc != nil {
		return defAcc
	}
	return nil
}

func (s *Server) handleCreateTerminal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProjectID *string `json:"project_id"`
		AccountID *string `json:"account_id"`
		Title     string  `json:"title"`
		Shell     string  `json:"shell"`
		Command   string  `json:"command"`
		CWD       string  `json:"cwd"`
		Cols      int     `json:"cols"`
		Rows      int     `json:"rows"`
		ClientID  string  `json:"client_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}

	cwd := body.CWD
	var prjDefaultAccID *string
	if body.ProjectID != nil && *body.ProjectID != "" {
		if prj, err := s.Projects.Get(*body.ProjectID); err == nil {
			if cwd == "" {
				cwd = prj.DisplayPath
			}
			prjDefaultAccID = prj.DefaultCodexAccountID
			if body.Shell == "" && prj.DefaultShell != nil {
				body.Shell = compatibleDefaultShell(*prj.DefaultShell)
			}
		}
	}
	if body.Shell == "" {
		body.Shell = s.resolveDefaultShell()
	}
	if cwd == "" {
		cwd, _ = os.UserHomeDir()
	}

	cmdTrimmed := strings.TrimSpace(body.Command)
	cmdLower := strings.ToLower(cmdTrimmed)
	isCodexCmd := cmdLower == "codex" || strings.HasPrefix(cmdLower, "codex ")

	var acc *accounts.Account
	explicitAccount := body.AccountID != nil && *body.AccountID != ""
	var env []string
	var accName string
	if a := s.resolveCodexAccountForCWD(cwd, body.AccountID, prjDefaultAccID); a != nil {
		if a.Provider == "codex" && a.HomePath != "" {
			env = s.Accounts.CodexEnv(a.HomePath)
		}
		// Only attach account badge/owner metadata to the tab when explicitly requested or running Codex.
		if explicitAccount || isCodexCmd {
			acc = a
			accName = a.DisplayName
		}
	}
	var accIDPtr *string
	if acc != nil {
		accIDPtr = &acc.ID
	}

	// Authoritatively apply configured agent permission flags from SQLite app_settings
	// when a codex / agy command arrives without explicit permission flags.
	body.Command = s.ensureAgentPermissionFlags(body.Command)
	cmdTrimmed = strings.TrimSpace(body.Command)
	cmdLower = strings.ToLower(cmdTrimmed)

	// Preserve native terminal scrollback (essential for smooth desktop & mobile scrolling)
	if isCodexCmd && !strings.HasPrefix(cmdLower, "codex login") && !strings.Contains(cmdLower, "--no-alt-screen") {
		if cmdLower == "codex" {
			body.Command = "codex --no-alt-screen"
		} else {
			body.Command = "codex --no-alt-screen " + strings.TrimSpace(cmdTrimmed[len("codex"):])
		}
	}

	// Ensure no background quota probe has the Antigravity OS keyring swapped while launching agy.
	if cmdLower == "agy" || strings.HasPrefix(cmdLower, "agy ") {
		providers.AntigravityKeyringMu.Lock()
		providers.AntigravityKeyringMu.Unlock()
		providers.MarkAntigravityLaunchCooldown(4 * time.Second)
	}

	info, err := s.Terminals.Create(terminal.CreateRequest{
		ProjectID:   body.ProjectID,
		AccountID:   accIDPtr,
		AccountName: accName,
		Title:       body.Title,
		Shell:       body.Shell,
		Command:     body.Command,
		CWD:         cwd,
		Env:         env,
		Cols:        body.Cols,
		Rows:        body.Rows,
		ClientID:    body.ClientID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "PTY_CREATE_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, info)
}

func (s *Server) handleDeleteTerminal(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.Terminals.Kill(id); err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"killed": id})
}

// handleOpenExternalTerminal launches external apps (Explorer, VS Code, Cursor, Windows Terminal, PowerShell) at CWD.
func (s *Server) handleOpenExternalTerminal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		CWD       string  `json:"cwd"`
		AccountID *string `json:"account_id"`
		App       string  `json:"app"` // "terminal" (default) | "explorer" | "vscode" | "cursor" | "powershell"
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	cwd := body.CWD
	if cwd == "" {
		cwd, _ = os.UserHomeDir()
	}
	var env []string
	if acc := s.resolveCodexAccountForCWD(cwd, body.AccountID, nil); acc != nil && acc.HomePath != "" {
		env = s.Accounts.CodexEnv(acc.HomePath)
	}
	var cmd *exec.Cmd
	if runtime.GOOS != "windows" {
		app := strings.ToLower(strings.TrimSpace(body.App))
		var candidates []string
		switch app {
		case "explorer":
			if runtime.GOOS == "darwin" {
				candidates = []string{"open"}
			} else {
				candidates = []string{"xdg-open"}
			}
		case "vscode", "code":
			candidates = []string{"code"}
		case "cursor":
			candidates = []string{"cursor"}
		case "powershell":
			writeErr(w, http.StatusBadRequest, "EXTERNAL_OPEN_FAILED", "External PowerShell is only available on Windows")
			return
		case "", "terminal":
			if runtime.GOOS == "darwin" {
				candidates = []string{"open"}
			} else {
				candidates = []string{"x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "xterm"}
			}
		default:
			writeErr(w, http.StatusBadRequest, "EXTERNAL_OPEN_FAILED", "Unsupported application")
			return
		}
		for _, name := range candidates {
			if binary, err := exec.LookPath(name); err == nil {
				args := []string{}
				if app == "explorer" || app == "vscode" || app == "code" || app == "cursor" {
					args = append(args, cwd)
				}
				if runtime.GOOS == "darwin" && (app == "" || app == "terminal") {
					args = []string{"-a", "Terminal", cwd}
				}
				cmd = exec.Command(binary, args...)
				cmd.Dir = cwd
				break
			}
		}
		if cmd == nil {
			writeErr(w, http.StatusNotFound, "EXTERNAL_OPEN_FAILED", "Application not found on this machine")
			return
		}
	} else {
		switch strings.ToLower(strings.TrimSpace(body.App)) {
		case "explorer":
			cmd = exec.Command("explorer.exe", cwd)
		case "vscode", "code":
			if bin, err := exec.LookPath("code"); err == nil {
				cmd = exec.Command(bin, cwd)
			} else {
				cmd = exec.Command("cmd.exe", "/C", "code", ".")
				cmd.Dir = cwd
			}
		case "cursor":
			if bin, err := exec.LookPath("cursor"); err == nil {
				cmd = exec.Command(bin, cwd)
			} else {
				cmd = exec.Command("cmd.exe", "/C", "cursor", ".")
				cmd.Dir = cwd
			}
		case "powershell":
			cmd = exec.Command("cmd.exe", "/C", "start", "powershell.exe", "-NoExit")
			cmd.Dir = cwd
		default:
			if wt, err := exec.LookPath("wt.exe"); err == nil {
				cmd = exec.Command(wt, "-d", cwd)
			} else {
				cmd = exec.Command("cmd.exe", "/C", "start", "powershell.exe", "-NoExit")
				cmd.Dir = cwd
			}
		}
	}
	if len(env) > 0 {
		cmd.Env = env
	}
	if err := cmd.Start(); err != nil {
		writeErr(w, http.StatusInternalServerError, "EXTERNAL_OPEN_FAILED", err.Error())
		return
	}
	go func() { _ = cmd.Wait() }()
	writeJSON(w, http.StatusOK, map[string]string{"status": "opened", "cwd": cwd, "app": body.App})
}

func (s *Server) handleResizeTerminal(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		ClientID string `json:"client_id"`
		Cols     int    `json:"cols"`
		Rows     int    `json:"rows"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	if err := s.Terminals.Resize(id, body.ClientID, body.Cols, body.Rows); err != nil {
		if errors.Is(err, terminal.ErrNotController) {
			writeErr(w, http.StatusForbidden, "NOT_CONTROLLER", err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, "RESIZE_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cols": body.Cols, "rows": body.Rows})
}

func (s *Server) handleControlTerminal(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		ClientID string `json:"client_id"`
		Device   string `json:"device"`
		Fit      *struct {
			Cols int `json:"cols"`
			Rows int `json:"rows"`
		} `json:"fit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ClientID == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "client_id is required")
		return
	}
	fitCols, fitRows := 0, 0
	if body.Fit != nil {
		fitCols, fitRows = body.Fit.Cols, body.Fit.Rows
	}
	info, err := s.Terminals.TakeControl(id, body.ClientID, body.Device, fitCols, fitRows)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handlePhoneControlAll(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ClientID string `json:"client_id"`
		Mode     string `json:"mode"` // "restore_all" | "take_back_all"
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ClientID == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "client_id and mode are required")
		return
	}
	if body.Mode != "restore_all" && body.Mode != "take_back_all" {
		writeErr(w, http.StatusBadRequest, "INVALID_MODE", "mode must be restore_all or take_back_all")
		return
	}
	updated := s.Terminals.PhoneControlAll(body.ClientID, body.Mode)
	writeJSON(w, http.StatusOK, map[string]any{"updated": len(updated), "items": updated})
}

func (s *Server) handleAgentHook(w http.ResponseWriter, r *http.Request) {
	termID := strings.TrimSpace(r.Header.Get("X-Tako-Terminal-Id"))
	if termID == "" {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ignored"})
		return
	}
	var body struct {
		TurnID               string          `json:"turn_id"`
		TurnIDAlt            string          `json:"turnId"`
		AgentID              string          `json:"agent_id"`
		AgentIDAlt           string          `json:"agentId"`
		FullyIdle            *bool           `json:"fullyIdle"`
		FullyIdleAlt         *bool           `json:"fully_idle"`
		Reason               string          `json:"terminationReason"`
		ReasonAlt            string          `json:"termination_reason"`
		RolloutPrompt        string          `json:"tako_rollout_prompt"`
		LastUserInput        string          `json:"lastUserInput"`
		LastUserInputAlt     string          `json:"last_user_input"`
		HookEventName        string          `json:"hook_event_name"`
		Event                string          `json:"event"`
		HookEventAlt         string          `json:"hookEventName"`
		Type                 string          `json:"type"`
		ToolName             string          `json:"tool_name"`
		ToolNameAlt          string          `json:"toolName"`
		ToolInput            json.RawMessage `json:"tool_input"`
		ToolInputAlt         json.RawMessage `json:"toolInput"`
		StepIdx              *int            `json:"stepIdx"`
		StepIdxAlt           *int            `json:"step_idx"`
		Prompt               string          `json:"prompt"`
		UserPrompt           string          `json:"user_prompt"`
		LastAssistantMessage string          `json:"last_assistant_message"`
		AssistantMessage     string          `json:"assistant_message"`
		TranscriptPath       string          `json:"transcript_path"`
		TranscriptPathAlt    string          `json:"transcriptPath"`

		SessionID         string `json:"session_id"`
		SessionIDAlt      string `json:"sessionId"`
		ThreadID          string `json:"thread_id"`
		ConversationID    string `json:"conversation_id"`
		ConversationIDAlt string `json:"conversationId"`
	}
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	raw = bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf})
	if json.Unmarshal(raw, &body) != nil {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ignored"})
		return
	}
	agyHeaderEvent := strings.TrimSpace(r.Header.Get("X-Tako-Hook-Event"))
	evName := body.HookEventName
	if evName == "" {
		evName = body.HookEventAlt
	}
	if evName == "" {
		evName = body.Event
	}
	if evName == "" {
		evName = body.Type
	}
	if evName == "" {
		evName = agyHeaderEvent
	}
	toolName := body.ToolName
	if toolName == "" {
		toolName = body.ToolNameAlt
	}
	agentID := body.AgentID
	if agentID == "" {
		agentID = body.AgentIDAlt
	}
	transcriptPath := body.TranscriptPath
	if transcriptPath == "" {
		transcriptPath = body.TranscriptPathAlt
	}
	lastUserInput := body.LastUserInput
	if lastUserInput == "" {
		lastUserInput = body.LastUserInputAlt
	}
	prompt := body.Prompt
	if prompt == "" {
		prompt = body.UserPrompt
	}
	lastPreview := body.LastAssistantMessage
	if lastPreview == "" {
		lastPreview = body.AssistantMessage
	}
	if prompt == "" {
		prompt = lastUserInput
	}
	if body.TurnID == "" {
		body.TurnID = body.TurnIDAlt
	}
	if body.FullyIdle == nil {
		body.FullyIdle = body.FullyIdleAlt
	}
	if body.Reason == "" {
		body.Reason = body.ReasonAlt
	}
	if body.StepIdx == nil {
		body.StepIdx = body.StepIdxAlt
	}
	rawToolInput := body.ToolInput
	if len(rawToolInput) == 0 {
		rawToolInput = body.ToolInputAlt
	}
	var toolInputIsDaemon bool
	if len(rawToolInput) > 0 {
		var ti struct {
			IsDaemon    bool `json:"IsDaemon"`
			IsDaemonAlt bool `json:"is_daemon"`
		}
		if json.Unmarshal(rawToolInput, &ti) == nil {
			toolInputIsDaemon = ti.IsDaemon || ti.IsDaemonAlt
		}
	}
	stopStillBusy := strings.EqualFold(evName, "stop") && body.FullyIdle != nil && !*body.FullyIdle
	if strings.EqualFold(evName, "stop") && !stopStillBusy && strings.EqualFold(body.Reason, "error") {
		evName = "turnfailed"
	}
	provider := "codex"
	if agyHeaderEvent != "" || body.ConversationID != "" || body.ConversationIDAlt != "" ||
		strings.EqualFold(evName, "preinvocation") || strings.EqualFold(evName, "postinvocation") {
		provider = "antigravity"
	}
	nativeSessionID := body.SessionID
	if nativeSessionID == "" {
		nativeSessionID = body.SessionIDAlt
	}
	if nativeSessionID == "" {
		nativeSessionID = body.ThreadID
	}
	if nativeSessionID == "" {
		nativeSessionID = body.ConversationID
	}
	if nativeSessionID == "" {
		nativeSessionID = body.ConversationIDAlt
	}
	if evName != "" {
		info, _ := s.Terminals.ApplyHookEvent(termID, terminal.AgentHook{
			Event:             evName,
			Tool:              toolName,
			Prompt:            prompt,
			Reply:             lastPreview,
			RolloutPrompt:     body.RolloutPrompt,
			SessionID:         nativeSessionID,
			TurnID:            body.TurnID,
			AgentID:           agentID,
			TranscriptPath:    transcriptPath,
			Provider:          provider,
			ProviderIdle:      body.FullyIdle != nil && *body.FullyIdle,
			StopStillBusy:     stopStillBusy,
			HasLastUserInput:  strings.TrimSpace(lastUserInput) != "",
			StepIdx:           body.StepIdx,
			ToolInputIsDaemon: toolInputIsDaemon,
		})
		if info.Status == "running" && info.ActivityState == "working" && agentID == "" && strings.TrimSpace(prompt) != "" {
			s.maybeAutoRenameBranchOnFirstWork(info.CWD, prompt)
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleEventsWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true}) // Origin already verified by Auth.GuardMiddleware
	if err != nil {
		return
	}
	defer conn.CloseNow()

	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
	subID, replay, ch := s.Events.Subscribe(afterSeq)
	defer s.Events.Unsubscribe(subID)

	ctx := r.Context()
	for _, ev := range replay {
		ev.Replay = true
		b, _ := json.Marshal(ev)
		if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
			return
		}
	}

	// Reader goroutine to detect close
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				return
			}
		}
	}()

	for {
		select {
		case <-ctx.Done():
			return
		case <-closed:
			return
		case ev, ok := <-ch:
			if !ok {
				return
			}
			b, _ := json.Marshal(ev)
			if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleTerminalStreamWS(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	clientID := r.URL.Query().Get("client_id")
	if clientID == "" {
		clientID = "cli_" + strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	device := r.URL.Query().Get("device")
	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
	redraw := r.URL.Query().Get("redraw") == "true"

	sub, replay, curSeq, info, role, err := s.Terminals.Attach(id, clientID, device, afterSeq, redraw)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	defer s.Terminals.DetachSubscriber(id, sub)

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true}) // Origin already verified by GuardMiddleware
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1 << 20)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	// Send hello frame
	hello, _ := json.Marshal(map[string]any{
		"type":                 "hello",
		"terminal_id":          id,
		"client_id":            clientID,
		"role":                 role,
		"controller_client_id": info.ControllerClientID,
		"controller_device":    info.ControllerDevice,
		"held_at_phone_fit":    info.HeldAtPhoneFit,
		"desktop_mirror":       info.DesktopMirror,
		"geometry_host":        info.GeometryHost,
		"cols":                 info.Cols,
		"rows":                 info.Rows,
		"seq":                  curSeq,
		"replay_start_seq":     curSeq - int64(len(replay)),
		"replay_prefix":        sub.ReplayPrefix,
		"status":               info.Status,
	})
	if err := conn.Write(ctx, websocket.MessageText, hello); err != nil {
		return
	}
	if len(replay) > 0 {
		if err := conn.Write(ctx, websocket.MessageBinary, replay); err != nil {
			return
		}
	}
	replayEnd, _ := json.Marshal(map[string]any{"type": "replay_end", "seq": curSeq})
	_ = conn.Write(ctx, websocket.MessageText, replayEnd)

	// Writer goroutine
	go func() {
		defer cancel()
		for {
			select {
			case <-ctx.Done():
				return
			case chunk := <-sub.Out:
				if err := conn.Write(ctx, websocket.MessageBinary, chunk); err != nil {
					return
				}
			case ctrl := <-sub.Ctrl:
				b, _ := json.Marshal(ctrl)
				if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
					return
				}
			}
		}
	}()

	// Reader loop (Binary = stdin, Text = JSON control frames)
	for {
		msgType, data, err := conn.Read(ctx)
		if err != nil {
			if !errors.Is(err, io.EOF) {
				return
			}
			return
		}
		if msgType == websocket.MessageBinary {
			_ = s.Terminals.WriteInput(id, clientID, data)
		} else if msgType == websocket.MessageText {
			var ctrl struct {
				Type   string   `json:"type"`
				Cols   int      `json:"cols"`
				Rows   int      `json:"rows"`
				Data   string   `json:"data"`
				Chunks []string `json:"chunks"`
				Probe  string   `json:"probe"`
			}
			if json.Unmarshal(data, &ctrl) == nil {
				switch ctrl.Type {
				case "attachment_paste":
					if err := s.Terminals.WriteAttachmentPaste(ctx, id, clientID, ctrl.Chunks); err != nil {
						b, _ := json.Marshal(map[string]string{"type": "attachment_paste_error", "message": err.Error()})
						_ = conn.Write(ctx, websocket.MessageText, b)
					}
				case "terminal_response":
					_ = s.Terminals.WriteProtocolResponse(id, clientID, []byte(ctrl.Data))
				case "desktop_view", "phone_view":
					_ = s.Terminals.SetDesktopMirror(id, clientID, ctrl.Type == "desktop_view")
				case "resize":
					_ = s.Terminals.Resize(id, clientID, ctrl.Cols, ctrl.Rows)
				case "ping":
					b, _ := json.Marshal(map[string]any{"type": "pong", "probe": ctrl.Probe, "needs_replay": sub.NeedsReplay()})
					_ = conn.Write(ctx, websocket.MessageText, b)
				}
			}
		}
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": msg,
		},
	})
}
