package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const SessionCookieName = "tako_session"

type DaemonInfo struct {
	PID        int    `json:"pid"`
	Addr       string `json:"addr"`
	Version    string `json:"version"`
	LocalToken string `json:"local_token"`
	StartedAt  string `json:"started_at"`
}

type expiringSecret struct {
	expiresAt time.Time
	deviceID  string // empty for localhost sessions; set for paired mobile sessions
}

type DeviceValidator interface {
	ValidateDeviceToken(rawToken string) (deviceID string, ok bool)
	IsDeviceActive(deviceID string) bool
}

type Manager struct {
	localToken      string
	listenAddr      string
	trustedOrigins  []string
	deviceValidator DeviceValidator
	allowLAN        atomic.Bool

	mu             sync.Mutex
	bootstrapCodes map[string]expiringSecret
	sessions       map[string]expiringSecret
	desktopSession string
	wsTickets      map[string]expiringSecret
}

func (m *Manager) SetDeviceValidator(v DeviceValidator) {
	m.deviceValidator = v
}

func (m *Manager) SetAllowLAN(enabled bool) {
	m.allowLAN.Store(enabled)
}

func (m *Manager) AllowLAN() bool {
	return m.allowLAN.Load()
}

// CreateDeviceSession creates a browser session cookie bound to a paired device ID.
func (m *Manager) CreateDeviceSession(deviceID string) (string, error) {
	sess, err := randomHex(32)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneLocked()
	m.sessions[sess] = expiringSecret{expiresAt: time.Now().Add(7 * 24 * time.Hour), deviceID: deviceID}
	return sess, nil
}

// RevokeDeviceSessions immediately removes all active browser sessions belonging to a revoked device.
func (m *Manager) RevokeDeviceSessions(deviceID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for k, v := range m.sessions {
		if v.deviceID == deviceID {
			delete(m.sessions, k)
		}
	}
}

func NewManager(listenAddr string, trustedOrigins []string) (*Manager, error) {
	tok, err := randomHex(32)
	if err != nil {
		return nil, err
	}
	return &Manager{
		localToken:     tok,
		listenAddr:     listenAddr,
		trustedOrigins: trustedOrigins,
		bootstrapCodes: make(map[string]expiringSecret),
		sessions:       make(map[string]expiringSecret),
		wsTickets:      make(map[string]expiringSecret),
	}, nil
}

func (m *Manager) LocalToken() string {
	return m.localToken
}

// DesktopSession returns a credential valid for the lifetime of this daemon.
// Only the authenticated desktop process can request it through the API.
func (m *Manager) DesktopSession() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.desktopSession != "" {
		return m.desktopSession, nil
	}
	session, err := randomHex(32)
	if err != nil {
		return "", err
	}
	m.desktopSession = session
	m.sessions[session] = expiringSecret{}
	return session, nil
}

func (m *Manager) IsDesktopSession(session string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return session != "" && m.desktopSession != "" && subtle.ConstantTimeCompare([]byte(session), []byte(m.desktopSession)) == 1
}

func (m *Manager) AuthenticateLocalToken(r *http.Request) bool {
	authz := r.Header.Get("Authorization")
	return strings.HasPrefix(authz, "Bearer ") && subtle.ConstantTimeCompare([]byte(strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))), []byte(m.localToken)) == 1
}

func sessionValid(entry expiringSecret, now time.Time) bool {
	return entry.expiresAt.IsZero() || now.Before(entry.expiresAt)
}

func (m *Manager) WriteDaemonInfo(path string, version string) error {
	info := DaemonInfo{
		PID:        os.Getpid(),
		Addr:       m.listenAddr,
		Version:    version,
		LocalToken: m.localToken,
		StartedAt:  time.Now().Format(time.RFC3339),
	}
	b, err := json.MarshalIndent(info, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

func ReadDaemonInfo(path string) (*DaemonInfo, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var info DaemonInfo
	if err := json.Unmarshal(b, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// CreateBootstrapCode generates a one-time code valid for 60 seconds (used by `tako ui`).
func (m *Manager) CreateBootstrapCode() (string, error) {
	code, err := randomHex(24)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneLocked()
	m.bootstrapCodes[code] = expiringSecret{expiresAt: time.Now().Add(60 * time.Second)}
	return code, nil
}

// ExchangeBootstrapCode consumes a one-time bootstrap code and issues a browser session cookie value.
func (m *Manager) ExchangeBootstrapCode(code string) (string, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneLocked()
	entry, ok := m.bootstrapCodes[code]
	if !ok || time.Now().After(entry.expiresAt) {
		return "", false
	}
	delete(m.bootstrapCodes, code)
	sess, err := randomHex(32)
	if err != nil {
		return "", false
	}
	m.sessions[sess] = expiringSecret{expiresAt: time.Now().Add(24 * time.Hour)}
	return sess, true
}

// CreateWSTicket issues a one-time WebSocket ticket valid for 30 seconds.
func (m *Manager) CreateWSTicket() (string, error) {
	ticket, err := randomHex(24)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneLocked()
	m.wsTickets[ticket] = expiringSecret{expiresAt: time.Now().Add(30 * time.Second)}
	return ticket, nil
}

func (m *Manager) ConsumeWSTicket(ticket string) bool {
	if ticket == "" {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneLocked()
	entry, ok := m.wsTickets[ticket]
	if !ok || time.Now().After(entry.expiresAt) {
		return false
	}
	delete(m.wsTickets, ticket)
	return true
}

func (m *Manager) pruneLocked() {
	now := time.Now()
	for k, v := range m.bootstrapCodes {
		if now.After(v.expiresAt) {
			delete(m.bootstrapCodes, k)
		}
	}
	for k, v := range m.sessions {
		if !sessionValid(v, now) {
			delete(m.sessions, k)
		}
	}
	for k, v := range m.wsTickets {
		if now.After(v.expiresAt) {
			delete(m.wsTickets, k)
		}
	}
}

// IsTailscaleIP reports whether ip belongs to Tailscale's WireGuard address ranges:
// IPv4 100.64.0.0/10 (RFC 6598 CGNAT) or IPv6 fd7a:115c:a1e0::/48 (Tailscale ULA).
func IsTailscaleIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil {
		return ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127
	}
	if ip16 := ip.To16(); ip16 != nil {
		return ip16[0] == 0xfd &&
			ip16[1] == 0x7a &&
			ip16[2] == 0x11 &&
			ip16[3] == 0x5c &&
			ip16[4] == 0xa1 &&
			ip16[5] == 0xe0
	}
	return false
}

// IsTailscaleHost reports whether hostname (without port) is a Tailscale IP or MagicDNS (*.ts.net) host.
func IsTailscaleHost(hostname string) bool {
	h := strings.ToLower(strings.TrimSpace(hostname))
	if h == "" {
		return false
	}
	if strings.HasSuffix(h, ".ts.net") {
		return len(h) > len(".ts.net")
	}
	bare := strings.TrimPrefix(strings.TrimSuffix(h, "]"), "[")
	return IsTailscaleIP(net.ParseIP(bare))
}

func (m *Manager) IsHostAllowed(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		return false
	}
	// Strip port if present
	hostname := h
	if parsedHost, _, err := net.SplitHostPort(h); err == nil {
		if strings.Contains(parsedHost, ":") {
			hostname = "[" + parsedHost + "]"
		} else {
			hostname = parsedHost
		}
	} else if idx := strings.LastIndex(h, ":"); idx > 0 && !strings.Contains(h[idx:], "]") {
		hostname = h[:idx]
	}
	if hostname == "127.0.0.1" || hostname == "localhost" || hostname == "[::1]" || hostname == "wails.localhost" {
		return true
	}
	// Tailscale WireGuard mesh addresses (100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net) are private
	// tailnet endpoints and still require Tako's 6-digit pairing / session authentication.
	if IsTailscaleHost(hostname) {
		return true
	}
	if m.allowLAN.Load() {
		if strings.HasSuffix(hostname, ".local") {
			return true
		}
		bare := strings.TrimPrefix(strings.TrimSuffix(hostname, "]"), "[")
		if ip := net.ParseIP(bare); ip != nil && (ip.IsPrivate() || ip.IsLoopback()) {
			return true
		}
	}
	for _, allowed := range m.trustedOrigins {
		u, err := url.Parse(allowed)
		if err == nil && strings.EqualFold(u.Hostname(), hostname) {
			return true
		}
		if strings.HasPrefix(allowed, "*.") && strings.HasSuffix(hostname, strings.ToLower(allowed[1:])) {
			return true
		}
	}
	return false
}

func (m *Manager) IsOriginAllowed(origin string) bool {
	if origin == "" {
		return true // Non-browser clients (CLI, curl, Wails Go client) omit Origin
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return m.IsHostAllowed(u.Host)
}

func (m *Manager) AuthenticateRequest(r *http.Request, allowWSTicket bool) bool {
	// 1. Check Authorization: Bearer <local_token | remote_device_token>
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		tok := strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))
		if subtle.ConstantTimeCompare([]byte(tok), []byte(m.localToken)) == 1 {
			return true
		}
		if m.deviceValidator != nil {
			if _, ok := m.deviceValidator.ValidateDeviceToken(tok); ok {
				return true
			}
		}
	}

	// 2. Check HttpOnly browser session cookie (local or paired mobile device)
	if c, err := r.Cookie(SessionCookieName); err == nil && c.Value != "" {
		m.mu.Lock()
		entry, ok := m.sessions[c.Value]
		valid := ok && sessionValid(entry, time.Now())
		devID := entry.deviceID
		m.mu.Unlock()
		if valid {
			if devID == "" || devID == "@p2p" || m.deviceValidator == nil || m.deviceValidator.IsDeviceActive(devID) {
				return true
			}
		}
	}

	// 3. Optional one-time WS ticket (30s TTL)
	if allowWSTicket {
		if ticket := r.URL.Query().Get("ticket"); ticket != "" {
			return m.ConsumeWSTicket(ticket)
		}
	}
	return false
}

// AuthenticateLocalRequest excludes paired-device sessions from host GUI actions.
func (m *Manager) AuthenticateLocalRequest(r *http.Request) bool {
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		return subtle.ConstantTimeCompare([]byte(strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))), []byte(m.localToken)) == 1
	}
	if cookie, err := r.Cookie(SessionCookieName); err == nil {
		m.mu.Lock()
		entry, ok := m.sessions[cookie.Value]
		m.mu.Unlock()
		return ok && entry.deviceID == "" && sessionValid(entry, time.Now())
	}
	return false
}

// GuardMiddleware enforces Host + Origin checks (anti-CSWSH / DNS rebinding) and authentication.
func (m *Manager) GuardMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !m.IsHostAllowed(r.Host) {
			http.Error(w, `{"error":{"code":"FORBIDDEN_HOST","message":"Host header not allowed"}}`, http.StatusForbidden)
			return
		}
		if !m.IsOriginAllowed(r.Header.Get("Origin")) {
			http.Error(w, `{"error":{"code":"FORBIDDEN_ORIGIN","message":"Origin header not allowed"}}`, http.StatusForbidden)
			return
		}
		// Allow WebSocket endpoints to authenticate via one-time WS ticket or cookie/Bearer
		isWS := strings.HasPrefix(r.URL.Path, "/api/v1/events") || strings.HasSuffix(r.URL.Path, "/stream")
		if !m.AuthenticateRequest(r, isWS) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"UNAUTHORIZED","message":"Authentication required. Run 'tako ui' or provide Bearer token."}}`))
			return
		}
		next.ServeHTTP(w, r)
	})
}

func randomHex(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
