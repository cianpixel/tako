package hub

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/config"
	"github.com/cianpixel/tako/internal/hubembed"
	"github.com/cianpixel/tako/internal/relayconfig"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

const HubSessionCookieName = "tako_hub_session"

type Config struct {
	GitHubClientID     string
	GitHubClientSecret string
	GitHubAllowedUsers []string
	CORSOrigin         string
	RestartForUpdate   func()
}

type SignalEnvelope struct {
	FlowControl      string                `json:"flow_control,omitempty"`
	RoutesVersion    int                   `json:"routes_version,omitempty"`
	Lease            bool                  `json:"lease,omitempty"`
	RelaySettings    *relayconfig.Settings `json:"relay_settings,omitempty"`
	RelayVersion     int                   `json:"relay_version,omitempty"`
	PublicKey        string                `json:"public_key,omitempty"`
	Nonce            string                `json:"nonce,omitempty"`
	Counter          uint64                `json:"counter,omitempty"`
	Payload          string                `json:"payload,omitempty"`
	Type             string                `json:"type"`
	SessionID        string                `json:"session_id,omitempty"`
	ClientDeviceName string                `json:"client_device_name,omitempty"`
	SDP              string                `json:"sdp,omitempty"`
	Signature        string                `json:"signature,omitempty"`
	Candidate        json.RawMessage       `json:"candidate,omitempty"`
	Error            string                `json:"error,omitempty"`
	ActiveTerminals  int                   `json:"active_terminals,omitempty"`
	Version          string                `json:"version,omitempty"`
}

type activeHostConn struct {
	hostID          string
	userID          string
	ws              *websocket.Conn
	writeMu         sync.Mutex
	activeTerminals int
	version         string
	connectedAt     int64
	routesVersion   int
	relayVersion    int
	unresponsive    bool
	lastPresence    time.Time
}

func (hc *activeHostConn) SendJSON(ctx context.Context, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	hc.writeMu.Lock()
	defer hc.writeMu.Unlock()
	wctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return hc.ws.Write(wctx, websocket.MessageText, b)
}

type activeSignalClient struct {
	deviceID  string
	sessionID string
	hostID    string
	ws        *websocket.Conn
	writeMu   sync.Mutex
}

func (sc *activeSignalClient) SendJSON(ctx context.Context, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	sc.writeMu.Lock()
	defer sc.writeMu.Unlock()
	wctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return sc.ws.Write(wctx, websocket.MessageText, b)
}

type Server struct {
	Store *Store
	Cfg   Config

	mu               sync.RWMutex
	updateMu         sync.Mutex
	updateProgressMu sync.RWMutex
	updateProgress   hubUpdateProgress
	hosts            map[string]*activeHostConn     // hostID -> activeHostConn
	signalSessions   map[string]*activeSignalClient // sessionID -> activeSignalClient
	oauthStates      map[string]time.Time           // state -> expiresAt
}

func NewServer(store *Store, cfg Config) *Server {
	return &Server{
		Store:          store,
		Cfg:            cfg,
		hosts:          make(map[string]*activeHostConn),
		signalSessions: make(map[string]*activeSignalClient),
		oauthStates:    make(map[string]time.Time),
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/hub/v1/config", s.handleConfig)
	mux.HandleFunc("PUT /api/hub/v1/relay-settings", s.handleRelaySettings)
	mux.HandleFunc("GET /api/hub/v1/update", s.handleCheckUpdate)
	mux.HandleFunc("GET /api/hub/v1/update/progress", s.handleUpdateProgress)
	mux.HandleFunc("POST /api/hub/v1/update", s.handleApplyUpdate)
	mux.HandleFunc("GET /api/hub/v1/me", s.handleMe)
	mux.HandleFunc("POST /api/hub/v1/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/hub/v1/auth/logout", s.handleLogout)
	mux.HandleFunc("POST /api/hub/v1/auth/password", s.handleUpdatePassword)
	mux.HandleFunc("GET /api/hub/v1/auth/github/start", s.handleGitHubStart)
	mux.HandleFunc("GET /api/hub/v1/auth/github/callback", s.handleGitHubCallback)

	mux.HandleFunc("POST /api/hub/v1/device/start", s.handleDeviceStart)
	mux.HandleFunc("GET /api/hub/v1/device/info", s.handleDeviceInfo)
	mux.HandleFunc("POST /api/hub/v1/device/approve", s.handleDeviceApprove)
	mux.HandleFunc("POST /api/hub/v1/device/poll", s.handleDevicePoll)

	mux.HandleFunc("POST /api/hub/v1/host/invites", s.handleCreateHostInvite)
	mux.HandleFunc("GET /api/hub/v1/host/devices", s.handleListHostDevices)
	mux.HandleFunc("DELETE /api/hub/v1/host/devices/{id}", s.handleRevokeHostDevice)

	mux.HandleFunc("POST /api/hub/v1/pair/redeem", s.handleRedeemPairInvite)
	mux.HandleFunc("POST /api/hub/v1/hosts/query", s.handleQueryHosts)
	mux.HandleFunc("PATCH /api/hub/v1/hosts/{id}", s.handleRenameHost)
	mux.HandleFunc("DELETE /api/hub/v1/hosts/{id}", s.handleDeleteHost)

	mux.HandleFunc("GET /api/hub/v1/ws/host", s.handleHostWS)
	mux.HandleFunc("GET /api/hub/v1/ws/signal", s.handleClientSignalWS)

	distFS, err := hubembed.DistFS()
	if err == nil {
		mux.Handle("/", hubSPAHandler(distFS))
	}

	return s.corsMiddleware(mux)
}

func (s *Server) corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if s.Cfg.CORSOrigin != "" && origin != "" && (s.Cfg.CORSOrigin == "*" || strings.EqualFold(s.Cfg.CORSOrigin, origin)) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func writeHubJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeHubErr(w http.ResponseWriter, status int, code, msg string) {
	writeHubJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": msg,
		},
	})
}

func extractBearerOrCookie(r *http.Request, cookieName string) string {
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))
	}
	if cookieName != "" {
		if c, err := r.Cookie(cookieName); err == nil && c.Value != "" {
			return strings.TrimSpace(c.Value)
		}
	}
	return ""
}

func (s *Server) currentUser(r *http.Request) (*User, string, bool) {
	tok := extractBearerOrCookie(r, HubSessionCookieName)
	if tok == "" {
		tok = strings.TrimSpace(r.URL.Query().Get("session_token"))
	}
	if tok == "" {
		return nil, "", false
	}
	u, ok := s.Store.ValidateUserSession(tok)
	return u, tok, ok
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, rawToken string, maxAge int) {
	isHTTPS := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{
		Name:     HubSessionCookieName,
		Value:    rawToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   isHTTPS,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   maxAge,
	})
}

func (s *Server) decorateLiveHost(h *HostRecord) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	conn := s.hosts[h.ID]
	if conn != nil {
		h.Online = !conn.unresponsive
		h.ActiveTerminals = conn.activeTerminals
		if conn.version != "" {
			h.Version = conn.version
		}
	}
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	settings, err := s.Store.RelaySettings()
	if err != nil {
		writeHubErr(w, 500, "CONFIG_FAILED", "could not load Hub settings")
		return
	}
	ghEnabled := s.Cfg.GitHubClientID != "" && s.Cfg.GitHubClientSecret != ""
	writeHubJSON(w, http.StatusOK, map[string]any{
		"relay_settings": settings,
		"is_tako_hub":    true,
		"version":        config.AppVersion,
		"allow_signup":   false,
		"github_enabled": ghEnabled,
		"ice_servers":    []any{},
	})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	u, _, ok := s.currentUser(r)
	if !ok {
		writeHubJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"is_admin":      s.Store.IsAdmin(u.ID),
		"user":          u,
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	u, err := s.Store.AuthenticatePassword(body.Username, body.Password)
	if err != nil {
		writeHubErr(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", err.Error())
		return
	}
	sessTok, err := s.Store.CreateUserSession(u.ID, 30*24*time.Hour)
	if err != nil {
		writeHubErr(w, http.StatusInternalServerError, "SESSION_ERROR", err.Error())
		return
	}
	s.setSessionCookie(w, r, sessTok, 30*86400)
	writeHubJSON(w, http.StatusOK, map[string]any{
		"user":          u,
		"session_token": sessTok,
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	_, tok, ok := s.currentUser(r)
	if ok {
		s.Store.DeleteUserSession(tok)
	}
	s.setSessionCookie(w, r, "", -1)
	writeHubJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleUpdatePassword(w http.ResponseWriter, r *http.Request) {
	u, _, ok := s.currentUser(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "login required")
		return
	}
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewUsername     string `json:"new_username"`
		NewPassword     string `json:"new_password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	updated, err := s.Store.UpdateCredentials(u.ID, body.CurrentPassword, body.NewUsername, body.NewPassword)
	if err != nil {
		writeHubErr(w, http.StatusBadRequest, "UPDATE_FAILED", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (s *Server) handleGitHubStart(w http.ResponseWriter, r *http.Request) {
	if s.Cfg.GitHubClientID == "" || s.Cfg.GitHubClientSecret == "" {
		writeHubErr(w, http.StatusNotImplemented, "GITHUB_DISABLED", "GitHub OAuth is not configured on this Hub")
		return
	}
	state, err := RandomToken("ghs_", 16)
	if err != nil {
		writeHubErr(w, http.StatusInternalServerError, "STATE_ERR", err.Error())
		return
	}
	returnTo := strings.TrimSpace(r.URL.Query().Get("return_to"))
	if returnTo != "" && strings.HasPrefix(returnTo, "/") {
		state = state + "|" + url.QueryEscape(returnTo)
	}
	now := time.Now()
	s.mu.Lock()
	for k, exp := range s.oauthStates {
		if now.After(exp) {
			delete(s.oauthStates, k)
		}
	}
	s.oauthStates[state] = now.Add(10 * time.Minute)
	s.mu.Unlock()

	q := url.Values{
		"client_id": {s.Cfg.GitHubClientID},
		"state":     {state},
		"scope":     {"read:user"},
	}
	http.Redirect(w, r, "https://github.com/login/oauth/authorize?"+q.Encode(), http.StatusTemporaryRedirect)
}

func (s *Server) handleGitHubCallback(w http.ResponseWriter, r *http.Request) {
	state := r.URL.Query().Get("state")
	code := r.URL.Query().Get("code")
	s.mu.Lock()
	exp, ok := s.oauthStates[state]
	delete(s.oauthStates, state)
	s.mu.Unlock()
	if !ok || time.Now().After(exp) || code == "" {
		http.Error(w, "Invalid or expired OAuth state", http.StatusBadRequest)
		return
	}

	form := url.Values{
		"client_id":     {s.Cfg.GitHubClientID},
		"client_secret": {s.Cfg.GitHubClientSecret},
		"code":          {code},
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, "https://github.com/login/oauth/access_token", strings.NewReader(form.Encode()))
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		http.Error(w, "GitHub token exchange failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	var tokRes struct {
		AccessToken string `json:"access_token"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&tokRes)
	if tokRes.AccessToken == "" {
		http.Error(w, "GitHub access token missing", http.StatusUnauthorized)
		return
	}

	uReq, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, "https://api.github.com/user", nil)
	uReq.Header.Set("Authorization", "Bearer "+tokRes.AccessToken)
	uReq.Header.Set("Accept", "application/vnd.github+json")
	uResp, err := http.DefaultClient.Do(uReq)
	if err != nil {
		http.Error(w, "Failed to fetch GitHub profile", http.StatusBadGateway)
		return
	}
	defer uResp.Body.Close()

	var ghUser struct {
		ID    int64  `json:"id"`
		Login string `json:"login"`
	}
	_ = json.NewDecoder(uResp.Body).Decode(&ghUser)
	if ghUser.ID == 0 || ghUser.Login == "" {
		http.Error(w, "Invalid GitHub user profile", http.StatusUnauthorized)
		return
	}

	if len(s.Cfg.GitHubAllowedUsers) > 0 {
		allowed := false
		for _, cand := range s.Cfg.GitHubAllowedUsers {
			if strings.EqualFold(strings.TrimSpace(cand), ghUser.Login) {
				allowed = true
				break
			}
		}
		if !allowed {
			http.Error(w, "This GitHub account is not authorized on this Hub", http.StatusForbidden)
			return
		}
	}

	u, err := s.Store.UpsertGitHubUser(fmt.Sprintf("%d", ghUser.ID), ghUser.Login)
	if err != nil {
		http.Error(w, "Failed to save GitHub user", http.StatusInternalServerError)
		return
	}
	sessTok, err := s.Store.CreateUserSession(u.ID, 30*24*time.Hour)
	if err != nil {
		http.Error(w, "Failed to create session", http.StatusInternalServerError)
		return
	}
	s.setSessionCookie(w, r, sessTok, 30*86400)

	redirectTarget := "/"
	if _, encPath, has := strings.Cut(state, "|"); has {
		if dec, dErr := url.QueryUnescape(encPath); dErr == nil && strings.HasPrefix(dec, "/") {
			redirectTarget = dec
		}
	}
	http.Redirect(w, r, redirectTarget, http.StatusSeeOther)
}

func (s *Server) handleDeviceStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Hostname  string `json:"hostname"`
		OS        string `json:"os"`
		Arch      string `json:"arch"`
		Version   string `json:"version"`
		PublicKey string `json:"public_key"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	if strings.TrimSpace(body.PublicKey) == "" {
		writeHubErr(w, http.StatusBadRequest, "MISSING_KEY", "public_key is required")
		return
	}
	devCode, userCode, exp, err := s.Store.CreateDeviceCode(body.Hostname, body.OS, body.Arch, body.Version, body.PublicKey)
	if err != nil {
		writeHubErr(w, http.StatusInternalServerError, "DEVICE_START_FAILED", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{
		"device_code": devCode,
		"user_code":   userCode,
		"expires_at":  exp,
	})
}

func (s *Server) handleDeviceInfo(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.currentUser(r); !ok {
		writeHubErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "login required to view device request")
		return
	}
	rec, err := s.Store.GetPendingDeviceByUserCode(r.URL.Query().Get("user_code"))
	if err != nil {
		writeHubErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, rec)
}

func (s *Server) handleDeviceApprove(w http.ResponseWriter, r *http.Request) {
	u, _, ok := s.currentUser(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "login required")
		return
	}
	var body struct {
		UserCode    string `json:"user_code"`
		DisplayName string `json:"display_name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	host, err := s.Store.ApproveDeviceCode(u, body.UserCode, body.DisplayName)
	if err != nil {
		writeHubErr(w, http.StatusBadRequest, "APPROVE_FAILED", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{"host": host})
}

func (s *Server) handleDevicePoll(w http.ResponseWriter, r *http.Request) {
	var body struct {
		DeviceCode string `json:"device_code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	rec, err := s.Store.PollDeviceCode(body.DeviceCode)
	if err != nil {
		writeHubErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{
		"status":         rec.Status,
		"host_id":        rec.ApprovedHostID,
		"host_token":     rec.IssuedHostToken,
		"owner_username": rec.ApprovedUsername,
	})
}

func (s *Server) authenticateHostRequest(r *http.Request) (*HostRecord, bool) {
	tok := extractBearerOrCookie(r, "")
	if tok == "" {
		tok = strings.TrimSpace(r.URL.Query().Get("token"))
	}
	return s.Store.AuthenticateHostToken(tok)
}

func (s *Server) handleCreateHostInvite(w http.ResponseWriter, r *http.Request) {
	host, ok := s.authenticateHostRequest(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "INVALID_HOST_TOKEN", "valid host token required")
		return
	}
	inv, exp, err := s.Store.CreateHostInvite(host.ID, 10*time.Minute)
	if err != nil {
		writeHubErr(w, http.StatusInternalServerError, "INVITE_FAILED", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{
		"invite_token": inv,
		"host_id":      host.ID,
		"host_name":    host.Name,
		"public_key":   host.PublicKey,
		"expires_at":   exp,
	})
}

func (s *Server) handleListHostDevices(w http.ResponseWriter, r *http.Request) {
	host, ok := s.authenticateHostRequest(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "INVALID_HOST_TOKEN", "valid host token required")
		return
	}
	items, err := s.Store.ListHostPairedDevices(host.ID)
	if err != nil {
		writeHubErr(w, http.StatusInternalServerError, "DB_ERROR", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleRevokeHostDevice(w http.ResponseWriter, r *http.Request) {
	devID := r.PathValue("id")
	if host, ok := s.authenticateHostRequest(r); ok {
		if err := s.Store.RevokeHostPairedDevice(host.ID, devID); err != nil {
			writeHubErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
			return
		}
		s.closeDeviceConnections(host.ID, devID)
		writeHubJSON(w, http.StatusOK, map[string]any{"revoked": devID})
		return
	}
	if u, _, ok := s.currentUser(r); ok {
		hostID := strings.TrimSpace(r.URL.Query().Get("host_id"))
		if _, allowed := s.Store.ValidateClientAccessToHost(hostID, u.ID, ""); allowed {
			if err := s.Store.RevokeHostPairedDevice(hostID, devID); err != nil {
				writeHubErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
				return
			}
			s.closeDeviceConnections(hostID, devID)
			writeHubJSON(w, http.StatusOK, map[string]any{"revoked": devID})
			return
		}
	}
	writeHubErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "not authorized")
}

func (s *Server) handleRedeemPairInvite(w http.ResponseWriter, r *http.Request) {
	var body struct {
		InviteToken string `json:"invite_token"`
		DeviceName  string `json:"device_name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	devID, resumeTok, host, err := s.Store.RedeemHostInvite(body.InviteToken, body.DeviceName)
	if err != nil {
		writeHubErr(w, http.StatusUnauthorized, "INVALID_INVITE", err.Error())
		return
	}
	s.decorateLiveHost(host)
	writeHubJSON(w, http.StatusCreated, map[string]any{
		"device_id":    devID,
		"resume_token": resumeTok,
		"host":         host,
	})
}

func (s *Server) handleQueryHosts(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ResumeTokens []string `json:"resume_tokens"`
		CheckOnline  bool     `json:"check_online"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768)).Decode(&body)

	userID := ""
	if u, _, ok := s.currentUser(r); ok {
		userID = u.ID
	}
	hosts, revoked, err := s.Store.QueryAuthorizedHosts(userID, body.ResumeTokens)
	if err != nil {
		writeHubErr(w, http.StatusInternalServerError, "QUERY_FAILED", err.Error())
		return
	}
	if body.CheckOnline {
		s.probeHosts(r.Context(), hosts, func(ctx context.Context, hc *activeHostConn) error { return hc.ws.Ping(ctx) })
	}
	for i := range hosts {
		s.decorateLiveHost(&hosts[i])
	}
	if revoked == nil {
		revoked = []string{}
	}
	writeHubJSON(w, http.StatusOK, map[string]any{
		"hosts":          hosts,
		"revoked_tokens": revoked,
	})
}

// probeHosts checks only authorized hosts, with bounded parallelism and a shared deadline.
func (s *Server) probeHosts(parent context.Context, hosts []HostRecord, ping func(context.Context, *activeHostConn) error) {
	ctx, cancel := context.WithTimeout(parent, 4*time.Second)
	defer cancel()
	limit := make(chan struct{}, 16)
	var wg sync.WaitGroup
	for _, host := range hosts {
		s.mu.RLock()
		hc := s.hosts[host.ID]
		s.mu.RUnlock()
		if hc == nil {
			continue
		}
		wg.Add(1)
		go func(id string, conn *activeHostConn) {
			defer wg.Done()
			select {
			case limit <- struct{}{}:
				defer func() { <-limit }()
			case <-ctx.Done():
				return
			}
			started := time.Now()
			err := ping(ctx, conn)
			if parent.Err() != nil {
				return
			}
			s.mu.Lock()
			if s.hosts[id] == conn && (err == nil || !conn.lastPresence.After(started)) {
				conn.unresponsive = err != nil
			}
			s.mu.Unlock()
		}(host.ID, hc)
	}
	wg.Wait()
}

func (s *Server) handleRenameHost(w http.ResponseWriter, r *http.Request) {
	u, _, ok := s.currentUser(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "login required")
		return
	}
	var body struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeHubErr(w, http.StatusBadRequest, "BAD_JSON", err.Error())
		return
	}
	if err := s.Store.RenameHost(u.ID, r.PathValue("id"), body.Name); err != nil {
		writeHubErr(w, http.StatusBadRequest, "RENAME_FAILED", err.Error())
		return
	}
	writeHubJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteHost(w http.ResponseWriter, r *http.Request) {
	u, _, ok := s.currentUser(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "login required")
		return
	}
	hostID := r.PathValue("id")
	if err := s.Store.DeleteHost(u.ID, hostID); err != nil {
		writeHubErr(w, http.StatusNotFound, "NOT_FOUND", err.Error())
		return
	}
	s.mu.Lock()
	if hc := s.hosts[hostID]; hc != nil {
		delete(s.hosts, hostID)
		_ = hc.ws.Close(websocket.StatusPolicyViolation, "host unlinked")
	}
	s.mu.Unlock()
	writeHubJSON(w, http.StatusOK, map[string]any{"deleted": hostID})
}

func (s *Server) handleHostWS(w http.ResponseWriter, r *http.Request) {
	host, ok := s.authenticateHostRequest(r)
	if !ok {
		writeHubErr(w, http.StatusUnauthorized, "INVALID_HOST_TOKEN", "valid host token required")
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	conn.SetReadLimit(192 * 1024)

	hc := &activeHostConn{
		hostID:      host.ID,
		userID:      host.UserID,
		ws:          conn,
		version:     host.Version,
		connectedAt: time.Now().UnixMilli(),
	}

	s.mu.Lock()
	prev := s.hosts[host.ID]
	var staleClients []*activeSignalClient
	if prev != nil {
		for _, client := range s.signalSessions {
			if client.hostID == host.ID {
				staleClients = append(staleClients, client)
			}
		}
	}
	s.hosts[host.ID] = hc
	s.mu.Unlock()
	if prev != nil {
		_ = prev.ws.CloseNow()
	}
	for _, client := range staleClients {
		_ = client.ws.CloseNow()
	}
	s.Store.TouchHostSeen(host.ID, "")

	defer func() {
		s.mu.Lock()
		var clients []*activeSignalClient
		if s.hosts[host.ID] == hc {
			delete(s.hosts, host.ID)
			for _, client := range s.signalSessions {
				if client.hostID == host.ID {
					clients = append(clients, client)
				}
			}
		}
		s.mu.Unlock()
		for _, client := range clients {
			_ = client.ws.CloseNow()
		}
		s.Store.TouchHostSeen(host.ID, hc.version)
		_ = conn.CloseNow()
	}()

	ctx := r.Context()
	for {
		_, data, rErr := conn.Read(ctx)
		if rErr != nil {
			return
		}
		var env SignalEnvelope
		if json.Unmarshal(data, &env) != nil {
			continue
		}
		switch env.Type {
		case "presence":
			s.mu.Lock()
			hc.unresponsive = false
			hc.lastPresence = time.Now()
			hc.activeTerminals = env.ActiveTerminals
			hc.relayVersion = env.RelayVersion
			hc.routesVersion = env.RoutesVersion
			if env.Version != "" {
				hc.version = env.Version
			}
			s.mu.Unlock()
			s.Store.TouchHostSeen(host.ID, env.Version)
			if settings, err := s.Store.RelaySettings(); err == nil {
				_ = hc.SendJSON(ctx, SignalEnvelope{Type: "relay.policy", RelaySettings: &settings})
			}
		case "signal.answer", "signal.candidate", "signal.error", "relay.answer", "relay.data", "relay.error", "route.answer":
			if env.SessionID == "" {
				continue
			}
			s.mu.RLock()
			sc := s.signalSessions[env.SessionID]
			s.mu.RUnlock()
			if sc != nil && sc.hostID == host.ID {
				_ = sc.SendJSON(ctx, env)
			}
		}
	}
}

func (s *Server) handleClientSignalWS(w http.ResponseWriter, r *http.Request) {
	if !s.allowedSignalOrigin(r) {
		writeHubErr(w, http.StatusForbidden, "INVALID_ORIGIN", "WebSocket origin is not allowed")
		return
	}
	hostID := strings.TrimSpace(r.URL.Query().Get("host_id"))
	resumeToken := strings.TrimSpace(r.URL.Query().Get("resume_token"))
	userID := ""
	if u, _, ok := s.currentUser(r); ok {
		userID = u.ID
	}
	clientLabel, allowed := s.Store.ValidateClientAccessToHost(hostID, userID, resumeToken)
	if !allowed {
		writeHubErr(w, http.StatusUnauthorized, "DEVICE_REVOKED", "not authorized for this host")
		return
	}

	s.mu.RLock()
	hc := s.hosts[hostID]
	relaySupported := hc != nil && hc.relayVersion >= 1
	routesSupported := hc != nil && hc.routesVersion >= 1
	s.mu.RUnlock()
	if hc == nil {
		writeHubErr(w, http.StatusConflict, "HOST_OFFLINE", "target computer is currently offline")
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	conn.SetReadLimit(192 * 1024)

	sessionID := "sig_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]
	deviceID := ""
	if clientLabel != "Account Owner" {
		_ = s.Store.db.QueryRow("SELECT id FROM hub_paired_devices WHERE host_id=? AND resume_token_hash=?", hostID, HashTokenSHA256(resumeToken)).Scan(&deviceID)
	}
	sc := &activeSignalClient{
		deviceID:  deviceID,
		sessionID: sessionID,
		hostID:    hostID,
		ws:        conn,
	}

	s.mu.Lock()
	if s.hosts[hostID] != hc {
		s.mu.Unlock()
		_ = conn.CloseNow()
		return
	}
	s.signalSessions[sessionID] = sc
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		delete(s.signalSessions, sessionID)
		host := s.hosts[hostID]
		s.mu.Unlock()
		if host != nil {
			cleanupCtx, cancel := context.WithTimeout(context.Background(), time.Second)
			_ = host.SendJSON(cleanupCtx, SignalEnvelope{Type: "relay.close", SessionID: sessionID})
			cancel()
		}
		_ = conn.CloseNow()
	}()

	ctx := r.Context()
	settings, settingsErr := s.Store.RelaySettings()
	if settingsErr != nil {
		_ = conn.CloseNow()
		return
	}
	_ = sc.SendJSON(ctx, map[string]any{
		"type":             "signal.ready",
		"session_id":       sessionID,
		"ice_servers":      []any{},
		"relay_supported":  relaySupported && settings.Enabled,
		"routes_supported": routesSupported,
		"relay_settings":   settings,
	})

	for {
		_, data, rErr := conn.Read(ctx)
		if rErr != nil {
			return
		}
		var env SignalEnvelope
		if json.Unmarshal(data, &env) != nil {
			continue
		}
		switch env.Type {
		case "signal.offer", "signal.candidate", "relay.offer", "relay.data", "relay.close", "route.offer":
			if env.Type == "relay.offer" {
				policy, err := s.Store.RelaySettings()
				if err != nil || !policy.Enabled {
					_ = sc.SendJSON(ctx, SignalEnvelope{Type: "relay.error", Error: "Hub relay disabled by administrator"})
					continue
				}
				env.RelaySettings = &policy
			} else {
				env.RelaySettings = nil
			}
			env.SessionID = sessionID
			env.ClientDeviceName = clientLabel
			s.mu.RLock()
			curHost := s.hosts[hostID]
			s.mu.RUnlock()
			if curHost == nil {
				_ = sc.SendJSON(ctx, SignalEnvelope{Type: "signal.error", SessionID: sessionID, Error: "host went offline"})
				return
			}
			_ = curHost.SendJSON(ctx, env)
		}
	}
}

func (s *Server) allowedSignalOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	parsed, err := url.Parse(origin)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.Host == "" {
		return false
	}
	if strings.EqualFold(parsed.Host, r.Host) {
		return true
	}
	return s.Cfg.CORSOrigin != "" && (s.Cfg.CORSOrigin == "*" || strings.EqualFold(s.Cfg.CORSOrigin, origin))
}

func hubAssetContentType(p string) string {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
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

func hubSPAHandler(distFS fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(distFS))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeHubErr(w, http.StatusNotFound, "HUB_ONLY", "This server is a Tako Hub portal")
			return
		}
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
		if gzBytes, err := fs.ReadFile(distFS, p+".gz"); err == nil {
			w.Header().Set("Content-Type", hubAssetContentType(p))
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

func (s *Server) closeDeviceConnections(hostID, deviceID string) {
	s.mu.RLock()
	var clients []*activeSignalClient
	for _, client := range s.signalSessions {
		if client.hostID == hostID && client.deviceID == deviceID {
			clients = append(clients, client)
		}
	}
	s.mu.RUnlock()
	for _, client := range clients {
		_ = client.ws.Close(websocket.StatusPolicyViolation, "device revoked")
	}
}
