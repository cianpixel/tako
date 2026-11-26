package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/tako-dev/tako/internal/accounts"
	"github.com/tako-dev/tako/internal/auth"
	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/history"
	"github.com/tako-dev/tako/internal/projects"
	"github.com/tako-dev/tako/internal/providers"
	"github.com/tako-dev/tako/internal/remote"
	"github.com/tako-dev/tako/internal/storage"
	"github.com/tako-dev/tako/internal/terminal"
	"github.com/tako-dev/tako/internal/uiembed"
	"github.com/tako-dev/tako/internal/usage"
)

type Server struct {
	StartedAt time.Time
	DB        *storage.DB
	Auth      *auth.Manager
	Accounts  *accounts.Service
	Projects  *projects.Service
	History   *history.Service
	Terminals *terminal.Manager
	Remote    *remote.Service
	Usage     *usage.Service
	Events    *EventBus
	Shutdown  func()

	codexProbe providers.ProviderProbe
	agyProbe   providers.ProviderProbe
}

func NewServer(
	db *storage.DB,
	authMgr *auth.Manager,
	accSvc *accounts.Service,
	prjSvc *projects.Service,
	hisSvc *history.Service,
	trmMgr *terminal.Manager,
	remSvc *remote.Service,
	events *EventBus,
	shutdown func(),
) *Server {
	if remSvc != nil {
		authMgr.SetDeviceValidator(remSvc)
	}
	ctx := context.Background()
	return &Server{
		StartedAt:  time.Now(),
		DB:         db,
		Auth:       authMgr,
		Accounts:   accSvc,
		Projects:   prjSvc,
		History:    hisSvc,
		Terminals:  trmMgr,
		Remote:     remSvc,
		Usage:      usage.NewService(accSvc, prjSvc),
		Events:     events,
		Shutdown:   shutdown,
		codexProbe: providers.ProbeCodex(ctx),
		agyProbe:   providers.ProbeAntigravity(ctx),
	}
}

func (s *Server) Handler() http.Handler {
	root := http.NewServeMux()

	// 1. One-time browser bootstrap & public remote pairing handshake (protected by Host/Origin + one-time code)
	root.HandleFunc("GET /auth/bootstrap", s.handleBrowserBootstrap)
	root.HandleFunc("POST /api/v1/remote/pair", s.handleRemotePairComplete)

	// 2. Authenticated API routes
	apiMux := http.NewServeMux()
	apiMux.HandleFunc("GET /api/v1/health", s.handleHealth)
	apiMux.HandleFunc("GET /api/v1/capabilities", s.handleCapabilities)
	apiMux.HandleFunc("GET /api/v1/settings", s.handleListSettings)
	apiMux.HandleFunc("PUT /api/v1/settings/{key}", s.handlePutSetting)
	apiMux.HandleFunc("POST /api/v1/settings/batch", s.handleBatchSettings)
	apiMux.HandleFunc("GET /api/v1/fs/dirs", s.handleListDirectories)
	apiMux.HandleFunc("POST /api/v1/fs/pick-folder", s.handlePickFolder)
	apiMux.HandleFunc("POST /api/v1/auth/bootstrap-code", s.handleCreateBootstrapCode)
	apiMux.HandleFunc("POST /api/v1/ws-ticket", s.handleCreateWSTicket)
	apiMux.HandleFunc("POST /api/v1/daemon/stop", s.handleDaemonStop)

	apiMux.HandleFunc("POST /api/v1/remote/pair/start", s.handleRemotePairStart)
	apiMux.HandleFunc("GET /api/v1/remote/devices", s.handleListRemoteDevices)
	apiMux.HandleFunc("DELETE /api/v1/remote/devices/{id}", s.handleRevokeRemoteDevice)

	apiMux.HandleFunc("GET /api/v1/accounts", s.handleListAccounts)
	apiMux.HandleFunc("GET /api/v1/usage", s.handleGetUsage)
	apiMux.HandleFunc("POST /api/v1/accounts/codex", s.handleCreateCodexAccount)
	apiMux.HandleFunc("POST /api/v1/accounts/codex/import", s.handleImportCodexHome)
	apiMux.HandleFunc("POST /api/v1/accounts/antigravity/sync", s.handleSyncAntigravityAccount)
	apiMux.HandleFunc("POST /api/v1/accounts/antigravity/add", s.handleAddAntigravityAccount)
	apiMux.HandleFunc("POST /api/v1/accounts/antigravity/{id}/switch", s.handleSwitchAntigravityAccount)
	apiMux.HandleFunc("PATCH /api/v1/accounts/{id}", s.handleUpdateAccount)
	apiMux.HandleFunc("POST /api/v1/accounts/{id}/check", s.handleCheckAccount)
	apiMux.HandleFunc("DELETE /api/v1/accounts/{id}", s.handleDeleteAccount)

	apiMux.HandleFunc("GET /api/v1/projects", s.handleListProjects)
	apiMux.HandleFunc("POST /api/v1/projects", s.handleCreateProject)
	apiMux.HandleFunc("GET /api/v1/projects/defaults", s.handleProjectDefaults)
	apiMux.HandleFunc("POST /api/v1/projects/inspect", s.handleInspectProjectFolder)
	apiMux.HandleFunc("POST /api/v1/projects/resolve-drop", s.handleResolveDroppedFolder)
	apiMux.HandleFunc("POST /api/v1/projects/clone/check", s.handleCheckCloneTarget)
	apiMux.HandleFunc("POST /api/v1/projects/clone", s.handleCloneProject)
	apiMux.HandleFunc("POST /api/v1/projects/create-new", s.handleCreateNewProject)
	apiMux.HandleFunc("PATCH /api/v1/projects/{id}", s.handleUpdateProject)
	apiMux.HandleFunc("DELETE /api/v1/projects/{id}", s.handleDeleteProject)
	apiMux.HandleFunc("GET /api/v1/projects/{id}/worktrees", s.handleListWorktrees)
	apiMux.HandleFunc("POST /api/v1/projects/{id}/worktrees", s.handleCreateWorktree)
	apiMux.HandleFunc("DELETE /api/v1/projects/{id}/worktrees", s.handleDeleteWorktree)
	apiMux.HandleFunc("GET /api/v1/projects/{id}/branches", s.handleListBranches)

	apiMux.HandleFunc("GET /api/v1/workspace/tree", s.handleWorkspaceTree)
	apiMux.HandleFunc("GET /api/v1/workspace/file", s.handleWorkspaceFile)
	apiMux.HandleFunc("GET /api/v1/workspace/git/status", s.handleWorkspaceGitStatus)
	apiMux.HandleFunc("GET /api/v1/workspace/git/diff", s.handleWorkspaceGitDiff)
	apiMux.HandleFunc("POST /api/v1/workspace/git/stage", s.handleWorkspaceGitStage)
	apiMux.HandleFunc("POST /api/v1/workspace/git/unstage", s.handleWorkspaceGitUnstage)
	apiMux.HandleFunc("POST /api/v1/workspace/git/discard", s.handleWorkspaceGitDiscard)
	apiMux.HandleFunc("POST /api/v1/workspace/git/commit", s.handleWorkspaceGitCommit)
	apiMux.HandleFunc("POST /api/v1/workspace/git/sync", s.handleWorkspaceGitSync)
	apiMux.HandleFunc("GET /api/v1/workspace/git/branches", s.handleWorkspaceGitBranches)
	apiMux.HandleFunc("POST /api/v1/workspace/git/checkout", s.handleWorkspaceGitCheckout)
	apiMux.HandleFunc("GET /api/v1/workspace/checks", s.handleWorkspaceChecks)
	apiMux.HandleFunc("GET /api/v1/workspace/pr", s.handleWorkspacePR)
	apiMux.HandleFunc("POST /api/v1/workspace/pr/create", s.handleWorkspacePRCreate)
	apiMux.HandleFunc("POST /api/v1/workspace/pr/merge", s.handleWorkspacePRMerge)

	apiMux.HandleFunc("GET /api/v1/sessions", s.handleListSessions)
	apiMux.HandleFunc("GET /api/v1/sessions/{id}/log", s.handleSessionLog)
	apiMux.HandleFunc("GET /api/v1/sessions/{id}/resume-options", s.handleSessionResumeOptions)
	apiMux.HandleFunc("POST /api/v1/sessions/{id}/resume", s.handleSessionResume)
	apiMux.HandleFunc("POST /api/v1/sessions/{id}/handoff", s.handleSessionHandoff)
	apiMux.HandleFunc("POST /api/v1/history/rescan", s.handleRescanHistory)

	apiMux.HandleFunc("GET /api/v1/terminals", s.handleListTerminals)
	apiMux.HandleFunc("POST /api/v1/terminals", s.handleCreateTerminal)
	apiMux.HandleFunc("PATCH /api/v1/terminals/{id}", s.handleRenameTerminal)
	apiMux.HandleFunc("POST /api/v1/terminals/open-external", s.handleOpenExternalTerminal)
	apiMux.HandleFunc("DELETE /api/v1/terminals/{id}", s.handleDeleteTerminal)
	apiMux.HandleFunc("POST /api/v1/terminals/{id}/resize", s.handleResizeTerminal)
	apiMux.HandleFunc("POST /api/v1/terminals/{id}/control", s.handleControlTerminal)

	apiMux.HandleFunc("GET /api/v1/events", s.handleEventsWS)
	apiMux.HandleFunc("GET /api/v1/terminals/{id}/stream", s.handleTerminalStreamWS)

	root.Handle("/api/", s.Auth.GuardMiddleware(apiMux))

	// 3. Embedded Single-Page React UI
	distFS, err := uiembed.DistFS()
	if err == nil {
		root.Handle("/", spaFileHandler(distFS))
	}
	return root
}

func spaFileHandler(distFS fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(distFS))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p == "" {
			p = "index.html"
		}
		if p == "index.html" || p == "sw.js" || p == "manifest.webmanifest" {
			w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		}
		if _, err := fs.Stat(distFS, p); err == nil {
			fileServer.ServeHTTP(w, r)
			return
		}
		// Fallback to index.html for client-side routing
		indexBytes, err := fs.ReadFile(distFS, "index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		_, _ = w.Write(indexBytes)
	})
}

func (s *Server) handleBrowserBootstrap(w http.ResponseWriter, r *http.Request) {
	if !s.Auth.IsHostAllowed(r.Host) {
		http.Error(w, "Forbidden host", http.StatusForbidden)
		return
	}
	code := r.URL.Query().Get("code")
	sess, ok := s.Auth.ExchangeBootstrapCode(code)
	if !ok {
		http.Error(w, "Invalid or expired bootstrap code. Run 'tako ui' again.", http.StatusUnauthorized)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    sess,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		MaxAge:   86400,
	})
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (s *Server) handleCreateBootstrapCode(w http.ResponseWriter, r *http.Request) {
	code, err := s.Auth.CreateBootstrapCode()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"code": code})
}

func (s *Server) handleCreateWSTicket(w http.ResponseWriter, r *http.Request) {
	ticket, err := s.Auth.CreateWSTicket()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"ticket": ticket})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":           "ok",
		"version":          config.AppVersion,
		"uptime_sec":       int(time.Since(s.StartedAt).Seconds()),
		"active_terminals": len(s.Terminals.List()),
	})
}

func (s *Server) handleCapabilities(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"codex":       s.codexProbe,
		"antigravity": s.agyProbe,
	})
}

func (s *Server) handleListDirectories(w http.ResponseWriter, r *http.Request) {
	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	home, _ := os.UserHomeDir()
	desktop := ""
	if home != "" {
		desktop = filepath.Join(home, "Desktop")
	}

	// Collect available Windows drives (C:\, D:\, ...)
	var drives []string
	for c := 'C'; c <= 'Z'; c++ {
		d := fmt.Sprintf("%c:\\", c)
		if info, err := os.Stat(d); err == nil && info.IsDir() {
			drives = append(drives, d)
		}
	}

	if reqPath == "" {
		reqPath = home
	}
	cleanPath := filepath.Clean(reqPath)
	// Ensure drive roots like "C:" become "C:\"
	if len(cleanPath) == 2 && cleanPath[1] == ':' {
		cleanPath += `\`
	}

	entries, err := os.ReadDir(cleanPath)
	if err != nil {
		// Fallback to home directory if requested path doesn't exist yet
		if home != "" && cleanPath != home {
			cleanPath = home
			entries, err = os.ReadDir(cleanPath)
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, "READ_DIR_FAILED", err.Error())
			return
		}
	}

	type dirItem struct {
		Name        string `json:"name"`
		Path        string `json:"path"`
		IsCodexHome bool   `json:"is_codex_home"`
		IsGitRepo   bool   `json:"is_git_repo"`
	}

	items := make([]dirItem, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name := e.Name()
		full := filepath.Join(cleanPath, name)
		_, hasAuth := os.Stat(filepath.Join(full, "auth.json"))
		_, hasSessions := os.Stat(filepath.Join(full, "sessions"))
		_, hasGit := os.Stat(filepath.Join(full, ".git"))
		items = append(items, dirItem{
			Name:        name,
			Path:        full,
			IsCodexHome: hasAuth == nil || hasSessions == nil || strings.HasPrefix(strings.ToLower(name), ".codex"),
			IsGitRepo:   hasGit == nil,
		})
	}

	parent := filepath.Dir(cleanPath)
	if parent == cleanPath {
		parent = ""
	}

	_, curAuth := os.Stat(filepath.Join(cleanPath, "auth.json"))
	_, curSess := os.Stat(filepath.Join(cleanPath, "sessions"))
	_, curGit := os.Stat(filepath.Join(cleanPath, ".git"))

	writeJSON(w, http.StatusOK, map[string]any{
		"current_path":  cleanPath,
		"parent_path":   parent,
		"home_path":     home,
		"desktop_path":  desktop,
		"drives":        drives,
		"is_codex_home": curAuth == nil || curSess == nil,
		"is_git_repo":   curGit == nil,
		"items":         items,
	})
}

func (s *Server) handlePickFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title       string `json:"title"`
		InitialPath string `json:"initial_path"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	title := strings.TrimSpace(body.Title)
	if title == "" {
		title = "Select Folder"
	}
	initPath := strings.TrimSpace(body.InitialPath)
	if initPath == "" {
		if home, err := os.UserHomeDir(); err == nil {
			initPath = home
		}
	}

	// Pass parameters via environment variables to avoid any PowerShell quote/smart-quote injection.
	const psScript = `
Add-Type -AssemblyName System.Windows.Forms
$sh = New-Object -ComObject Shell.Application
$folder = $sh.BrowseForFolder(0, $env:TAKO_PICKER_TITLE, 0x51, $env:TAKO_PICKER_INIT)
if ($folder -ne $null) {
  [Console]::Out.Write($folder.Self.Path)
}
`

	cctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "powershell.exe", "-NoProfile", "-STA", "-Command", psScript)
	cmd.Env = append(os.Environ(), "TAKO_PICKER_TITLE="+title, "TAKO_PICKER_INIT="+initPath)
	out, err := cmd.Output()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "PICKER_FAILED", err.Error())
		return
	}
	picked := strings.TrimSpace(string(out))
	writeJSON(w, http.StatusOK, map[string]any{
		"path":      picked,
		"cancelled": picked == "",
	})
}

func (s *Server) handleDaemonStop(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "stopping"})
	if s.Shutdown != nil {
		go func() {
			time.Sleep(150 * time.Millisecond)
			s.Shutdown()
		}()
	}
}

func (s *Server) handleRemotePairStart(w http.ResponseWriter, r *http.Request) {
	if s.Remote == nil {
		writeErr(w, http.StatusNotImplemented, "REMOTE_DISABLED", "Remote service not initialized")
		return
	}
	code, expiresAt, err := s.Remote.StartPairing()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "PAIR_START_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"pair_code":  code,
		"expires_at": expiresAt,
	})
}

func (s *Server) handleRemotePairComplete(w http.ResponseWriter, r *http.Request) {
	if !s.Auth.IsHostAllowed(r.Host) || !s.Auth.IsOriginAllowed(r.Header.Get("Origin")) {
		writeErr(w, http.StatusForbidden, "FORBIDDEN_ORIGIN", "Host or Origin not allowed")
		return
	}
	if s.Remote == nil {
		writeErr(w, http.StatusNotImplemented, "REMOTE_DISABLED", "Remote service not initialized")
		return
	}
	var body struct {
		PairCode   string `json:"pair_code"`
		DeviceName string `json:"device_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	dev, rawToken, err := s.Remote.CompletePairing(body.PairCode, body.DeviceName)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "INVALID_PAIR_CODE", err.Error())
		return
	}
	if sessCookie, err := s.Auth.CreateDeviceSession(dev.ID); err == nil {
		http.SetCookie(w, &http.Cookie{
			Name:     auth.SessionCookieName,
			Value:    sessCookie,
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteStrictMode,
			MaxAge:   7 * 86400,
		})
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"device":       dev,
		"device_token": rawToken,
	})
}

func (s *Server) handleListRemoteDevices(w http.ResponseWriter, r *http.Request) {
	if s.Remote == nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []any{}})
		return
	}
	items, err := s.Remote.List()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleRevokeRemoteDevice(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if s.Remote == nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Remote service not initialized")
		return
	}
	if err := s.Remote.Revoke(id); err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Device not found or already revoked")
		return
	}
	s.Auth.RevokeDeviceSessions(id)
	writeJSON(w, http.StatusOK, map[string]string{"revoked": id})
}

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
		Command:     loginCmd,
		CWD:         cwd,
		Env:         providers.FilteredEnvWithCodexHome(acc.HomePath),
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
		ClientID string `json:"client_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if err := s.Accounts.PrepareNewAntigravityLogin(r.Context()); err != nil {
		writeErr(w, http.StatusInternalServerError, "AGY_PREPARE_LOGIN_FAILED", err.Error())
		return
	}
	cwd, _ := os.UserHomeDir()
	trm, err := s.Terminals.Create(terminal.CreateRequest{
		Title:    "Login: Antigravity",
		Command:  "agy",
		CWD:      cwd,
		Cols:     100,
		Rows:     30,
		ClientID: body.ClientID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "LOGIN_PTY_FAILED", err.Error())
		return
	}
	s.Events.Publish("account.changed", nil)
	writeJSON(w, http.StatusCreated, map[string]any{
		"login_terminal_id": trm.ID,
		"terminal":          trm,
	})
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
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Account not found")
		return
	}
	s.Events.Publish("account.changed", map[string]string{"id": id, "deleted": "true"})
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleListProjects(w http.ResponseWriter, r *http.Request) {
	items, err := s.Projects.List()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleCreateProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path                  string  `json:"path"`
		Name                  string  `json:"name"`
		DefaultCodexAccountID *string `json:"default_codex_account_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prj, err := s.Projects.EnsureByPath(r.Context(), body.Path, body.Name, body.DefaultCodexAccountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "PROJECT_CREATE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusCreated, prj)
}

func (s *Server) handleProjectDefaults(w http.ResponseWriter, r *http.Request) {
	home, _ := os.UserHomeDir()
	defaultCreateParent := ""
	defaultCloneDest := ""
	if home != "" {
		defaultCreateParent = filepath.Join(home, "tako", "projects")
		defaultCloneDest = filepath.Join(home, "Desktop")
		if info, err := os.Stat(defaultCloneDest); err != nil || !info.IsDir() {
			defaultCloneDest = defaultCreateParent
		}
	}
	if items, err := s.Projects.List(); err == nil && len(items) > 0 && items[0].DisplayPath != "" {
		if parent := filepath.Dir(items[0].DisplayPath); parent != "" && parent != "." {
			defaultCloneDest = parent
		}
	}
	gitAvailable := exec.CommandContext(r.Context(), "git", "--version").Run() == nil
	writeJSON(w, http.StatusOK, map[string]any{
		"home_path":             home,
		"default_create_parent": defaultCreateParent,
		"default_clone_dest":    defaultCloneDest,
		"git_available":         gitAvailable,
	})
}

func (s *Server) handleInspectProjectFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := s.Projects.InspectFolder(r.Context(), body.Path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "INSPECT_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleResolveDroppedFolder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path       string   `json:"path"`
		Name       string   `json:"name"`
		ChildNames []string `json:"child_names"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := s.Projects.ResolveDroppedFolder(r.Context(), body.Path, body.Name, body.ChildNames)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "RESOLVE_DROP_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleCheckCloneTarget(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL         string `json:"url"`
		Destination string `json:"destination"`
		FolderName  string `json:"folder_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	res, err := s.Projects.CheckCloneTarget(body.URL, body.Destination, body.FolderName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "CHECK_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleCloneProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL         string `json:"url"`
		Destination string `json:"destination"`
		FolderName  string `json:"folder_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prj, err := s.Projects.CloneFromURL(r.Context(), body.URL, body.Destination, body.FolderName)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "CLONE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusCreated, prj)
}

func (s *Server) handleCreateNewProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ParentPath string `json:"parent_path"`
		Name       string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	prj, err := s.Projects.CreateNewRepo(r.Context(), body.ParentPath, body.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "CREATE_NEW_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusCreated, prj)
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var raw map[string]json.RawMessage
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	var name *string
	var defaultAccID *string
	var clearDefaultAcc bool
	var defaultShell *string
	var remoteAllowed *bool

	if v, ok := raw["name"]; ok {
		var sVal string
		if json.Unmarshal(v, &sVal) == nil {
			name = &sVal
		}
	}
	if v, ok := raw["default_codex_account_id"]; ok {
		if string(v) == "null" || string(v) == `""` {
			clearDefaultAcc = true
		} else {
			var sVal string
			if json.Unmarshal(v, &sVal) == nil {
				defaultAccID = &sVal
			}
		}
	}
	if v, ok := raw["default_shell"]; ok {
		var sVal string
		if json.Unmarshal(v, &sVal) == nil {
			defaultShell = &sVal
		}
	}
	if v, ok := raw["remote_allowed"]; ok {
		var bVal bool
		if json.Unmarshal(v, &bVal) == nil {
			remoteAllowed = &bVal
		}
	}

	prj, err := s.Projects.Update(id, name, defaultAccID, clearDefaultAcc, defaultShell, remoteAllowed)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	s.Events.Publish("project.updated", prj)
	writeJSON(w, http.StatusOK, prj)
}

func (s *Server) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.Projects.Delete(id); err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", "Project not found")
		return
	}
	s.Events.Publish("project.updated", map[string]string{"id": id, "deleted": "true"})
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleListWorktrees(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	items, err := s.Projects.ListWorktrees(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleListBranches(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	items, err := s.Projects.ListBranches(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleCreateWorktree(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Branch     string `json:"branch"`
		BaseBranch string `json:"base_branch"`
		Path       string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	wt, err := s.Projects.CreateWorktree(r.Context(), id, body.Branch, body.BaseBranch, body.Path)
	if err != nil {
		if errors.Is(err, projects.ErrNotGitRepo) {
			writeErr(w, http.StatusBadRequest, "NOT_GIT_REPO", err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, "WORKTREE_CREATE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", map[string]string{"id": id, "worktree": wt.Path})
	writeJSON(w, http.StatusCreated, wt)
}

func (s *Server) handleDeleteWorktree(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Path  string `json:"path"`
		Force bool   `json:"force"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Path == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_JSON", "path is required")
		return
	}
	if err := s.Projects.RemoveWorktree(r.Context(), id, body.Path, body.Force); err != nil {
		if errors.Is(err, projects.ErrWorktreeDirty) {
			writeErr(w, http.StatusConflict, "WORKTREE_DIRTY", err.Error())
			return
		}
		if errors.Is(err, projects.ErrMainWorktree) {
			writeErr(w, http.StatusBadRequest, "MAIN_WORKTREE", err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, "WORKTREE_REMOVE_FAILED", err.Error())
		return
	}
	s.Events.Publish("project.updated", map[string]string{"id": id, "removed_worktree": body.Path})
	writeJSON(w, http.StatusOK, map[string]string{"removed": body.Path})
}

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
		trm, err := s.Terminals.Create(terminal.CreateRequest{
			AccountName:      "AGY Active",
			ResumedSessionID: &id,
			Title:            fmt.Sprintf("AGY Resume: %s", title),
			Command:          fmt.Sprintf("agy --conversation %s", nativeID),
			CWD:              cwd,
			Cols:             body.Cols,
			Rows:             body.Rows,
			ClientID:         body.ClientID,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "RESUME_PTY_FAILED", err.Error())
			return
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
			writeErr(w, http.StatusConflict, "RESUME_ACCOUNT_MISMATCH", "Selected account belongs to a different CODEX_HOME than the original session — native resume across homes is not supported.")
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

	cmdStr := fmt.Sprintf("codex resume --no-alt-screen %s", nativeID)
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

func (s *Server) handleListTerminals(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"items": s.Terminals.List()})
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
				body.Shell = *prj.DefaultShell
			}
		}
	}
	if cwd == "" {
		cwd, _ = os.UserHomeDir()
	}

	cmdTrimmed := strings.TrimSpace(body.Command)
	cmdLower := strings.ToLower(cmdTrimmed)
	isCodexCmd := cmdLower == "codex" || strings.HasPrefix(cmdLower, "codex ")

	var acc *accounts.Account
	selectedAccID := body.AccountID
	explicitAccount := selectedAccID != nil && *selectedAccID != ""
	if !explicitAccount {
		if wtAccID := s.DB.GetWorktreeCodexAccountID(cwd); wtAccID != "" {
			selectedAccID = &wtAccID
		} else if prjDefaultAccID != nil && *prjDefaultAccID != "" {
			selectedAccID = prjDefaultAccID
		} else if defAcc, err := s.Accounts.GetGlobalDefault("codex"); err == nil && defAcc != nil {
			selectedAccID = &defAcc.ID
		}
	}
	var env []string
	var accName string
	if selectedAccID != nil && *selectedAccID != "" {
		a, err := s.Accounts.Get(*selectedAccID)
		if err != nil {
			if explicitAccount {
				writeErr(w, http.StatusBadRequest, "ACCOUNT_NOT_FOUND", "Selected account not found")
				return
			}
		} else {
			if a.Provider == "codex" && a.HomePath != "" {
				env = providers.FilteredEnvWithCodexHome(a.HomePath)
			}
			// Only attach account badge/owner metadata to the tab when explicitly requested or running Codex.
			if explicitAccount || isCodexCmd {
				acc = a
				accName = a.DisplayName
			}
		}
	}
	var accIDPtr *string
	if acc != nil {
		accIDPtr = &acc.ID
	}

	// Preserve native terminal scrollback (essential for smooth desktop & mobile scrolling)
	if isCodexCmd && !strings.HasPrefix(cmdLower, "codex login") && !strings.Contains(cmdLower, "--no-alt-screen") {
		if cmdLower == "codex" {
			body.Command = "codex --no-alt-screen"
		} else {
			body.Command = "codex --no-alt-screen " + strings.TrimSpace(cmdTrimmed[len("codex"):])
		}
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
	if body.AccountID != nil && *body.AccountID != "" {
		if acc, err := s.Accounts.Get(*body.AccountID); err == nil && acc.HomePath != "" {
			env = providers.FilteredEnvWithCodexHome(acc.HomePath)
		}
	} else if wtAccID := s.DB.GetWorktreeCodexAccountID(cwd); wtAccID != "" {
		if acc, err := s.Accounts.Get(wtAccID); err == nil && acc.HomePath != "" {
			env = providers.FilteredEnvWithCodexHome(acc.HomePath)
		}
	} else if defAcc, err := s.Accounts.GetGlobalDefault("codex"); err == nil && defAcc != nil && defAcc.HomePath != "" {
		env = providers.FilteredEnvWithCodexHome(defAcc.HomePath)
	}
	var cmd *exec.Cmd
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
	info, err := s.Terminals.TakeControl(id, body.ClientID, fitCols, fitRows)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, info)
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
	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
	redraw := r.URL.Query().Get("redraw") == "true"

	sub, replay, curSeq, info, role, err := s.Terminals.Attach(id, clientID, afterSeq, redraw)
	if err != nil {
		writeErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	defer s.Terminals.Detach(id, clientID)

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
		"cols":                 info.Cols,
		"rows":                 info.Rows,
		"seq":                  curSeq,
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
				Type string `json:"type"`
				Cols int    `json:"cols"`
				Rows int    `json:"rows"`
			}
			if json.Unmarshal(data, &ctrl) == nil {
				switch ctrl.Type {
				case "resize":
					_ = s.Terminals.Resize(id, clientID, ctrl.Cols, ctrl.Rows)
				case "ping":
					_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"pong"}`))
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
