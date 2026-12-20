package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/accounts"
	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/history"
	"github.com/cianpixel/tako/internal/p2p"
	"github.com/cianpixel/tako/internal/projects"
	"github.com/cianpixel/tako/internal/providers"
	"github.com/cianpixel/tako/internal/remote"
	"github.com/cianpixel/tako/internal/storage"
	"github.com/cianpixel/tako/internal/terminal"
	"github.com/cianpixel/tako/internal/uiembed"
	"github.com/cianpixel/tako/internal/usage"
)

type Server struct {
	StartedAt       time.Time
	DB              *storage.DB
	Auth            *auth.Manager
	Accounts        *accounts.Service
	Projects        *projects.Service
	History         *history.Service
	Terminals       *terminal.Manager
	Remote          *remote.Service
	P2P             *p2p.Manager
	Usage           *usage.Service
	mobileWorkloads *mobileWorkloads
	Events          *EventBus
	Shutdown        func()

	probeMu                 sync.RWMutex
	probeOnce               sync.Once
	probeContext            context.Context
	probeCancel             context.CancelFunc
	codexProbe              providers.ProviderProbe
	agyProbe                providers.ProviderProbe
	gitWatcher              *gitWatchManager
	fileOpsInit             sync.Once
	fileOps                 *workspaceFileOperationManager
	handlerOnce             sync.Once
	cachedHandler           http.Handler
	firstWorkMu             sync.Mutex
	workspaceSleepMu        sync.Mutex
	workspaceSleepCancelMu  sync.Mutex
	workspaceSleepCancelled map[string]time.Time
	workspaceWakeGeneration map[string]uint64
	firstWorkBusy           map[string]bool
	firstWorkSettled        map[string]bool
	listenAddr              string
	lanApplyFn              func(enabled bool) bool
	lanStatusFn             func() bool
}

func (s *Server) SetListenAddr(addr string) {
	s.listenAddr = strings.TrimSpace(addr)
	if s.P2P != nil {
		if _, port, err := net.SplitHostPort(s.listenAddr); err == nil {
			s.P2P.SetDirectHTTPOrigin("http://127.0.0.1:" + port)
		}
	}
}

func (s *Server) SetLANController(applyFn func(enabled bool) bool, statusFn func() bool) {
	s.lanApplyFn = applyFn
	s.lanStatusFn = statusFn
}

func (s *Server) Close() {
	if s.probeCancel != nil {
		s.probeCancel()
	}
	if s.mobileWorkloads != nil {
		s.mobileWorkloads.close()
	}
	if s.P2P != nil {
		s.P2P.Close()
	}
	if s.fileOps != nil {
		s.fileOps.Close()
	}
	if s.gitWatcher != nil {
		s.gitWatcher.Close()
	}
	defaultCatFilePool.CloseAll()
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
	if db != nil && trmMgr != nil {
		if raw, ok, err := db.GetSetting("app_settings"); err == nil && ok && len(raw) > 0 {
			var stored struct {
				MobileAutoRestoreFitMs *int64 `json:"mobileAutoRestoreFitMs"`
			}
			if json.Unmarshal(raw, &stored) == nil {
				trmMgr.SetAutoRestoreFitMs(stored.MobileAutoRestoreFitMs)
			}
		}
	}
	probeCtx, probeCancel := context.WithCancel(context.Background())
	srv := &Server{
		StartedAt:    time.Now(),
		DB:           db,
		Auth:         authMgr,
		Accounts:     accSvc,
		Projects:     prjSvc,
		History:      hisSvc,
		Terminals:    trmMgr,
		Remote:       remSvc,
		Usage:        usage.NewService(accSvc, prjSvc),
		Events:       events,
		Shutdown:     shutdown,
		codexProbe:   providers.DetectCodex(),
		agyProbe:     providers.DetectAntigravity(),
		probeCancel:  probeCancel,
		probeContext: probeCtx,
		gitWatcher:   newGitWatchManager(events),
	}
	srv.P2P = p2p.NewManager(db, authMgr, srv.Handler, func() int {
		if srv.Terminals == nil {
			return 0
		}
		return len(srv.Terminals.List())
	})
	if db != nil && trmMgr != nil {
		var err error
		srv.mobileWorkloads, err = newMobileWorkloads(srv)
		if err != nil {
			log.Printf("mobile workloads unavailable: %v", err)
		}
	}
	return srv
}

func (s *Server) Handler() http.Handler {
	s.handlerOnce.Do(func() {
		s.cachedHandler = s.buildHandler()
	})
	return s.cachedHandler
}

func (s *Server) buildHandler() http.Handler {
	root := http.NewServeMux()

	// 1. One-time browser bootstrap & public remote pairing handshake (protected by Host/Origin + one-time code)
	root.HandleFunc("GET /auth/bootstrap", s.handleBrowserBootstrap)
	root.HandleFunc("POST /auth/desktop", s.handleDesktopSessionCookie)
	root.HandleFunc("GET /tako-route", func(w http.ResponseWriter, r *http.Request) {
		if s.P2P == nil {
			http.NotFound(w, r)
			return
		}
		s.P2P.ServeDirectRoute(w, r)
	})
	root.HandleFunc("POST /api/v1/remote/pair", s.handleRemotePairComplete)

	// 2. Authenticated API routes
	apiMux := http.NewServeMux()
	apiMux.HandleFunc("GET /api/v1/health", s.handleHealth)
	apiMux.HandleFunc("GET /api/v1/update", s.handleCheckUpdate)
	apiMux.HandleFunc("POST /api/v1/update", s.handleStartLinuxUpdate)
	apiMux.HandleFunc("GET /api/v1/update/progress", s.handleLinuxUpdateProgress)
	apiMux.HandleFunc("GET /api/v1/ui-bundle/manifest", s.handleUIBundleManifest)
	apiMux.HandleFunc("GET /api/v1/ui-bundle/asset", s.handleUIBundleAsset)
	apiMux.HandleFunc("GET /api/v1/capabilities", s.handleCapabilities)
	apiMux.HandleFunc("GET /api/v1/rail/catalog", s.handleRailCatalog)
	apiMux.HandleFunc("GET /api/v1/settings", s.handleListSettings)
	apiMux.HandleFunc("PUT /api/v1/settings/{key}", s.handlePutSetting)
	apiMux.HandleFunc("POST /api/v1/settings/batch", s.handleBatchSettings)
	apiMux.HandleFunc("GET /api/v1/fs/dirs", s.handleListDirectories)
	apiMux.HandleFunc("POST /api/v1/fs/pick-folder", s.handlePickFolder)
	apiMux.HandleFunc("POST /api/v1/auth/bootstrap-code", s.handleCreateBootstrapCode)
	apiMux.HandleFunc("POST /api/v1/auth/desktop-session", s.handleCreateDesktopSession)
	apiMux.HandleFunc("POST /api/v1/ws-ticket", s.handleCreateWSTicket)
	apiMux.HandleFunc("POST /api/v1/daemon/stop", s.handleDaemonStop)

	apiMux.HandleFunc("POST /api/v1/remote/pair/start", s.handleRemotePairStart)
	apiMux.HandleFunc("GET /api/v1/remote/network", s.handleRemoteNetworkInfo)
	apiMux.HandleFunc("GET /api/v1/remote/devices", s.handleListRemoteDevices)
	apiMux.HandleFunc("DELETE /api/v1/remote/devices/{id}", s.handleRevokeRemoteDevice)
	apiMux.HandleFunc("GET /api/v1/remote/hub/status", s.handleHubStatus)
	apiMux.HandleFunc("POST /api/v1/remote/hub/connect", s.handleHubConnect)
	apiMux.HandleFunc("POST /api/v1/remote/hub/disconnect", s.handleHubDisconnect)
	apiMux.HandleFunc("POST /api/v1/remote/hub/invite", s.handleHubCreateQRInvite)
	apiMux.HandleFunc("GET /api/v1/remote/hub/devices", s.handleHubListDevices)
	apiMux.HandleFunc("DELETE /api/v1/remote/hub/devices/{id}", s.handleHubRevokeDevice)

	apiMux.HandleFunc("GET /api/v1/accounts", s.handleListAccounts)
	apiMux.HandleFunc("GET /api/v1/accounts/export", s.handleExportAccounts)
	apiMux.HandleFunc("POST /api/v1/accounts/import", s.handleImportAccounts)
	apiMux.HandleFunc("GET /api/v1/activity/marks", s.handleActivityMarks)
	apiMux.HandleFunc("GET /api/v1/activity/history", s.handleActivityHistory)
	apiMux.HandleFunc("GET /api/v1/workspace/sleeping-agents", s.handleSleepingAgents)
	apiMux.HandleFunc("PATCH /api/v1/workspace/sleeping-agents", s.handleSleepingAgents)
	apiMux.HandleFunc("POST /api/v1/workspace/sleep", s.handleWorkspaceSleep)
	apiMux.HandleFunc("POST /api/v1/workspace/sleep/cancel", s.handleCancelWorkspaceSleep)
	apiMux.HandleFunc("GET /api/v1/workspace/sleep-states", s.handleWorkspaceSleepStates)
	apiMux.HandleFunc("POST /api/v1/workspace/wake", s.handleWorkspaceWake)
	apiMux.HandleFunc("PATCH /api/v1/activity/marks", s.handleActivityMarks)
	apiMux.HandleFunc("GET /api/v1/tasks", s.handleWorkspaceTasks)
	apiMux.HandleFunc("POST /api/v1/tasks", s.handleWorkspaceTasks)
	apiMux.HandleFunc("PUT /api/v1/tasks/{id}", s.handleWorkspaceTasks)
	apiMux.HandleFunc("DELETE /api/v1/tasks/{id}", s.handleWorkspaceTasks)
	apiMux.HandleFunc("GET /api/v1/usage", s.handleGetUsage)
	apiMux.HandleFunc("GET /api/v1/mobile/{kind}", s.handleMobileWorkloads)
	apiMux.HandleFunc("POST /api/v1/mobile/agent", s.handleCreateMobileAgent)
	apiMux.HandleFunc("POST /api/v1/mobile/{kind}", s.handleMobileWorkloads)
	apiMux.HandleFunc("PUT /api/v1/mobile/{kind}/{id}", s.handleMobileWorkloads)
	apiMux.HandleFunc("DELETE /api/v1/mobile/{kind}/{id}", s.handleMobileWorkloads)
	apiMux.HandleFunc("GET /api/v1/mobile/run/{id}/output", s.handleMobileRunOutput)
	apiMux.HandleFunc("POST /api/v1/mobile/automation/{id}/run", s.handleMobileAutomationRun)
	apiMux.HandleFunc("POST /api/v1/accounts/codex", s.handleCreateCodexAccount)
	apiMux.HandleFunc("POST /api/v1/accounts/codex/import", s.handleImportCodexHome)
	apiMux.HandleFunc("GET /api/v1/accounts/codex/history-sharing", s.handleCodexHistorySharing)
	apiMux.HandleFunc("PUT /api/v1/accounts/codex/history-sharing", s.handleCodexHistorySharing)
	apiMux.HandleFunc("POST /api/v1/accounts/codex/{id}/relogin", s.handleReloginCodexAccount)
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
	apiMux.HandleFunc("POST /api/v1/projects/{id}/worktrees/prepare", s.handlePrepareWorktree)
	apiMux.HandleFunc("POST /api/v1/projects/{id}/worktrees/removal-check", s.handleCheckWorktreeRemoval)
	apiMux.HandleFunc("GET /api/v1/worktree-settings", s.handleGetWorktreeSettings)
	apiMux.HandleFunc("PUT /api/v1/worktree-settings", s.handlePutWorktreeSettings)
	apiMux.HandleFunc("GET /api/v1/projects/{id}/worktree-options", s.handleGetWorktreeOptions)
	apiMux.HandleFunc("PUT /api/v1/projects/{id}/worktree-options", s.handlePutWorktreeOptions)
	apiMux.HandleFunc("DELETE /api/v1/projects/{id}/worktrees", s.handleDeleteWorktree)
	apiMux.HandleFunc("GET /api/v1/projects/{id}/branches", s.handleListBranches)

	apiMux.HandleFunc("GET /api/v1/workspace/tree", s.handleWorkspaceTree)
	apiMux.HandleFunc("GET /api/v1/workspace/file", s.handleWorkspaceFile)
	apiMux.HandleFunc("PUT /api/v1/workspace/file", s.handleWorkspaceWriteFile)
	apiMux.HandleFunc("GET /api/v1/workspace/file/raw", s.handleWorkspaceFileRaw)
	apiMux.HandleFunc("POST /api/v1/workspace/reveal", s.handleWorkspaceReveal)
	apiMux.HandleFunc("POST /api/v1/workspace/file-operation", s.handleWorkspaceFileOperation)
	apiMux.HandleFunc("GET /api/v1/workspace/file-history", s.handleWorkspaceHistory)
	apiMux.HandleFunc("GET /api/v1/workspace/archive", s.handleWorkspaceArchive)
	apiMux.HandleFunc("POST /api/v1/workspace/import", s.handleWorkspaceImport)
	apiMux.HandleFunc("POST /api/v1/workspace/desktop-action", s.handleWorkspaceDesktopAction)
	apiMux.HandleFunc("POST /api/v1/workspace/paste", s.handleWorkspacePaste)
	apiMux.HandleFunc("GET /api/v1/workspace/watch", s.handleWorkspaceWatch)
	apiMux.HandleFunc("GET /api/v1/workspace/files", s.handleWorkspaceFindFiles)
	apiMux.HandleFunc("GET /api/v1/workspace/search", s.handleWorkspaceSearch)
	apiMux.HandleFunc("GET /api/v1/workspace/git/status", s.handleWorkspaceGitStatus)
	apiMux.HandleFunc("GET /api/v1/workspace/git/diff", s.handleWorkspaceGitDiff)
	apiMux.HandleFunc("GET /api/v1/workspace/git/file-diff", s.handleWorkspaceGitFileDiff)
	apiMux.HandleFunc("POST /api/v1/workspace/git/stage", s.handleWorkspaceGitStage)
	apiMux.HandleFunc("POST /api/v1/workspace/git/unstage", s.handleWorkspaceGitUnstage)
	apiMux.HandleFunc("POST /api/v1/workspace/git/discard", s.handleWorkspaceGitDiscard)
	apiMux.HandleFunc("POST /api/v1/workspace/git/commit", s.handleWorkspaceGitCommit)
	apiMux.HandleFunc("POST /api/v1/workspace/git/generate-commit-message", s.handleWorkspaceGitGenerateCommitMessage)
	apiMux.HandleFunc("POST /api/v1/workspace/git/sync", s.handleWorkspaceGitSync)
	apiMux.HandleFunc("GET /api/v1/workspace/git/branches", s.handleWorkspaceGitBranches)
	apiMux.HandleFunc("POST /api/v1/workspace/git/checkout", s.handleWorkspaceGitCheckout)
	apiMux.HandleFunc("GET /api/v1/workspace/git/history", s.handleWorkspaceGitHistory)
	apiMux.HandleFunc("GET /api/v1/workspace/git/compare", s.handleWorkspaceGitCompare)
	apiMux.HandleFunc("POST /api/v1/workspace/git/resolve", s.handleWorkspaceGitResolve)
	apiMux.HandleFunc("POST /api/v1/workspace/git/operation", s.handleWorkspaceGitOperation)
	apiMux.HandleFunc("GET /api/v1/workspace/checks", s.handleWorkspaceChecks)
	apiMux.HandleFunc("GET /api/v1/workspace/pr", s.handleWorkspacePR)
	apiMux.HandleFunc("POST /api/v1/workspace/pr/create", s.handleWorkspacePRCreate)
	apiMux.HandleFunc("POST /api/v1/workspace/pr/merge", s.handleWorkspacePRMerge)
	apiMux.HandleFunc("GET /api/v1/workspace/pr/comments", s.handleWorkspacePRComments)
	apiMux.HandleFunc("POST /api/v1/workspace/pr/comments", s.handleWorkspacePRCommentCreate)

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
	apiMux.HandleFunc("POST /api/v1/terminals/phone-control", s.handlePhoneControlAll)
	apiMux.HandleFunc("POST /api/v1/terminals/{id}/link-targets", s.handleTerminalLinkTargets)
	apiMux.HandleFunc("POST /api/v1/terminals/{id}/upload", s.handleUploadTerminalFiles)
	apiMux.HandleFunc("POST /api/v1/hooks/agent", s.handleAgentHook)
	apiMux.HandleFunc("POST /api/v1/notifications/native", s.handleNativeNotification)
	apiMux.HandleFunc("POST /api/v1/notifications/clicked", s.handleNativeNotificationClicked)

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

func assetContentType(p string) string {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".webp":
		return "image/webp"
	case ".html":
		return "text/html; charset=utf-8"
	case ".ttf":
		return "font/ttf"
	case ".woff":
		return "font/woff"
	case ".woff2":
		return "font/woff2"
	case ".wasm":
		return "application/wasm"
	default:
		if ct := mime.TypeByExtension(filepath.Ext(p)); ct != "" {
			return ct
		}
		return "application/octet-stream"
	}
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
		// Serve pre-gzipped embedded assets (.js.gz, .css.gz, .svg.gz) with zero runtime CPU
		if gzBytes, err := fs.ReadFile(distFS, p+".gz"); err == nil {
			w.Header().Set("Content-Type", assetContentType(p))
			w.Header().Set("Vary", "Accept-Encoding")
			if strings.HasPrefix(p, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
				w.Header().Set("Content-Encoding", "gzip")
				_, _ = w.Write(gzBytes)
				return
			}
			if gr, gerr := gzip.NewReader(bytes.NewReader(gzBytes)); gerr == nil {
				defer gr.Close()
				_, _ = io.Copy(w, gr)
				return
			}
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

func (s *Server) handleCreateDesktopSession(w http.ResponseWriter, r *http.Request) {
	if !s.Auth.AuthenticateLocalToken(r) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	session, err := s.Auth.DesktopSession()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"session": session})
}

func (s *Server) handleDesktopSessionCookie(w http.ResponseWriter, r *http.Request) {
	remoteHost, _, err := net.SplitHostPort(r.RemoteAddr)
	origin := r.Header.Get("Origin")
	if err != nil || net.ParseIP(remoteHost) == nil || !net.ParseIP(remoteHost).IsLoopback() ||
		!s.Auth.IsHostAllowed(r.Host) ||
		(origin != "http://127.0.0.1:47821" && origin != "http://localhost:47821" && origin != "http://127.0.0.1:5173" && origin != "http://localhost:5173") ||
		!s.Auth.IsDesktopSession(r.Header.Get("X-Tako-Desktop-Session")) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: auth.SessionCookieName, Value: r.Header.Get("X-Tako-Desktop-Session"), Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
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
		"platform":         runtime.GOOS,
		"ui_build_id":      loadEmbeddedUIManifest().BuildID,
		"uptime_sec":       int(time.Since(s.StartedAt).Seconds()),
		"active_terminals": len(s.Terminals.List()),
	})
}

func (s *Server) handleCapabilities(w http.ResponseWriter, r *http.Request) {
	codex, agy := s.providerProbes()
	writeJSON(w, http.StatusOK, map[string]any{
		"codex":       codex,
		"antigravity": agy,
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
	cmd := config.HideWindow(exec.CommandContext(cctx, "powershell.exe", "-NoProfile", "-STA", "-Command", psScript))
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

func (s *Server) handleRemoteNetworkInfo(w http.ResponseWriter, r *http.Request) {
	lanEnabled := s.DB != nil && s.DB.IsLanAccessEnabled()
	if s.lanApplyFn != nil {
		s.lanApplyFn(lanEnabled)
	}
	port := "47821"
	listeningOnLAN := false
	boundAll := false
	if s.listenAddr != "" {
		if host, p, err := net.SplitHostPort(s.listenAddr); err == nil {
			if p != "" {
				port = p
			}
			if host == "0.0.0.0" || host == "::" || host == "" {
				listeningOnLAN = true
				boundAll = true
			}
		}
	}
	if s.lanStatusFn != nil {
		listeningOnLAN = s.lanStatusFn()
	}
	urls := detectLANURLs(port)
	tsURLs := detectTailscaleURLs(port)
	writeJSON(w, http.StatusOK, map[string]any{
		"lan_enabled":            lanEnabled,
		"listening_on_lan":       listeningOnLAN,
		"listening_on_tailscale": boundAll || len(tsURLs) > 0,
		"port":                   port,
		"lan_urls":               urls,
		"tailscale_urls":         tsURLs,
	})
}

// DetectLANIPs returns active private IPv4 addresses on non-virtual LAN/Wi-Fi interfaces,
// sorted with 192.168.x.x first, then 10.x.x.x, then 172.16-31.x.x.
func DetectLANIPs() []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var ips []net.IP
	seen := make(map[string]bool)
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagPointToPoint != 0 {
			continue
		}
		nameLower := strings.ToLower(iface.Name)
		if strings.Contains(nameLower, "vethernet") || strings.Contains(nameLower, "wsl") || strings.Contains(nameLower, "docker") || strings.Contains(nameLower, "virtual") || strings.Contains(nameLower, "vmware") || strings.Contains(nameLower, "tailscale") {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil {
				continue
			}
			ip4 := ip.To4()
			if ip4 == nil || !ip4.IsPrivate() || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			key := ip4.String()
			if !seen[key] {
				seen[key] = true
				ips = append(ips, ip4)
			}
		}
	}
	priority := func(ip net.IP) int {
		if ip[0] == 192 && ip[1] == 168 {
			return 0
		}
		if ip[0] == 10 {
			return 1
		}
		return 2
	}
	sort.Slice(ips, func(i, j int) bool {
		pi, pj := priority(ips[i]), priority(ips[j])
		if pi != pj {
			return pi < pj
		}
		return ips[i].String() < ips[j].String()
	})
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, ip.String())
	}
	return out
}

// DetectTailscaleIPs returns active Tailscale IPv4 (100.64.0.0/10) addresses on the host,
// including point-to-point Wintun / utun / tailscale0 tunnel interfaces.
func DetectTailscaleIPs() []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var ips []net.IP
	seen := make(map[string]bool)
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		nameLower := strings.ToLower(iface.Name)
		if strings.Contains(nameLower, "vethernet") ||
			strings.Contains(nameLower, "wsl") ||
			strings.Contains(nameLower, "docker") ||
			strings.Contains(nameLower, "vmware") ||
			strings.Contains(nameLower, "vbox") {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil {
				continue
			}
			ip4 := ip.To4()
			if ip4 == nil || !auth.IsTailscaleIP(ip4) {
				continue
			}
			key := ip4.String()
			if !seen[key] {
				seen[key] = true
				ips = append(ips, ip4)
			}
		}
	}
	sort.Slice(ips, func(i, j int) bool {
		return ips[i].String() < ips[j].String()
	})
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, ip.String())
	}
	return out
}

func detectLANURLs(port string) []string {
	ips := DetectLANIPs()
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, fmt.Sprintf("http://%s:%s", ip, port))
	}
	return out
}

func detectTailscaleURLs(port string) []string {
	ips := DetectTailscaleIPs()
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, fmt.Sprintf("http://%s:%s", ip, port))
	}
	return out
}

func (s *Server) providerProbes() (providers.ProviderProbe, providers.ProviderProbe) {
	s.probeMu.RLock()
	defer s.probeMu.RUnlock()
	return s.codexProbe, s.agyProbe
}

// StartProviderProbes enriches cheap installation detection after API initialization.
func (s *Server) StartProviderProbes() {
	s.startProviderProbesWith(providers.ProbeCodex, providers.ProbeAntigravity)
}

func (s *Server) startProviderProbesWith(probes ...func(context.Context) providers.ProviderProbe) {
	s.probeOnce.Do(func() {
		ctx := s.probeContext
		if ctx == nil {
			return
		}
		for _, probe := range probes {
			go func(probe func(context.Context) providers.ProviderProbe) {
				result := probe(ctx)
				if ctx.Err() != nil {
					return
				}
				s.probeMu.Lock()
				if result.ID == "codex" {
					s.codexProbe = result
				} else {
					s.agyProbe = result
				}
				s.probeMu.Unlock()
				if s.Events != nil {
					s.Events.Publish("capabilities.updated", map[string]string{"provider": result.ID})
				}
			}(probe)
		}
	})
}
