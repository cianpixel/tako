package p2p

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/tako-dev/tako/internal/auth"
	"github.com/tako-dev/tako/internal/config"
	"github.com/tako-dev/tako/internal/relayconfig"
	"github.com/tako-dev/tako/internal/storage"
)

const hubConfigSettingKey = "tako_hub_config"

type ICEServerEntry struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

type PersistedHubConfig struct {
	HubURL           string           `json:"hub_url"`
	HostID           string           `json:"host_id,omitempty"`
	HostToken        string           `json:"host_token,omitempty"`
	OwnerUsername    string           `json:"owner_username,omitempty"`
	PrivateKeyHex    string           `json:"private_key_hex,omitempty"`
	PublicKeyB64     string           `json:"public_key_b64,omitempty"`
	CustomICEServers []ICEServerEntry `json:"custom_ice_servers,omitempty"`
}

type HubStatusSnapshot struct {
	RelaySettings    relayconfig.Settings `json:"relay_settings"`
	Linked           bool                 `json:"linked"`
	Connected        bool                 `json:"connected"`
	HubURL           string               `json:"hub_url"`
	HostID           string               `json:"host_id,omitempty"`
	OwnerUsername    string               `json:"owner_username,omitempty"`
	PublicKeyB64     string               `json:"public_key_b64,omitempty"`
	CustomICEServers []ICEServerEntry     `json:"custom_ice_servers"`
	PendingUserCode  string               `json:"pending_user_code,omitempty"`
	PendingVerifyURL string               `json:"pending_verify_url,omitempty"`
	PendingExpiresAt int64                `json:"pending_expires_at,omitempty"`
	LastError        string               `json:"last_error,omitempty"`
	ActiveP2PPeers   int                  `json:"active_p2p_peers"`
}

type QRInviteResult struct {
	QRURL       string `json:"qr_url"`
	InviteToken string `json:"invite_token"`
	HostID      string `json:"host_id"`
	HostName    string `json:"host_name"`
	PublicKey   string `json:"public_key"`
	ExpiresAt   int64  `json:"expires_at"`
}

type signalEnvelope struct {
	RoutesVersion    int                   `json:"routes_version,omitempty"`
	Lease            bool                  `json:"lease,omitempty"`
	RelaySettings    *relayconfig.Settings `json:"relay_settings,omitempty"`
	RelayVersion     int                   `json:"relay_version,omitempty"`
	Type             string                `json:"type"`
	SessionID        string                `json:"session_id,omitempty"`
	ClientDeviceName string                `json:"client_device_name,omitempty"`
	SDP              string                `json:"sdp,omitempty"`
	Signature        string                `json:"signature,omitempty"`
	Candidate        json.RawMessage       `json:"candidate,omitempty"`
	Error            string                `json:"error,omitempty"`
	ActiveTerminals  int                   `json:"active_terminals,omitempty"`
	Version          string                `json:"version,omitempty"`
	PublicKey        string                `json:"public_key,omitempty"`
	Nonce            string                `json:"nonce,omitempty"`
	Counter          uint64                `json:"counter,omitempty"`
	Payload          string                `json:"payload,omitempty"`
}

type peerSession struct {
	leased           bool
	pc               *webrtc.PeerConnection
	remoteDescReady  bool
	queuedCandidates []webrtc.ICECandidateInit
	mu               sync.Mutex
}

type Manager struct {
	db               *storage.DB
	authMgr          *auth.Manager
	getHandler       func() http.Handler
	countTerminalsFn func() int

	mu               sync.Mutex
	cfg              PersistedHubConfig
	privKey          ed25519.PrivateKey
	connected        bool
	lastError        string
	pendingUserCode  string
	pendingVerifyURL string
	pendingExpiresAt int64
	loopCancel       context.CancelFunc
	pollCancel       context.CancelFunc
	peers            map[string]*peerSession
	liveLeases       map[string]bool
	closed           bool
	relaySettings    relayconfig.Settings
}

func NewManager(
	db *storage.DB,
	authMgr *auth.Manager,
	getHandler func() http.Handler,
	countTerminalsFn func() int,
) *Manager {
	m := &Manager{
		db:               db,
		authMgr:          authMgr,
		getHandler:       getHandler,
		countTerminalsFn: countTerminalsFn,
		relaySettings:    relayconfig.Default(),
		peers:            make(map[string]*peerSession),
		liveLeases:       make(map[string]bool),
	}
	m.loadConfigLocked()
	return m
}

func normalizeHubURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return "", errors.New("Hub URL is required")
	}
	if !strings.HasPrefix(trimmed, "http://") && !strings.HasPrefix(trimmed, "https://") {
		trimmed = "https://" + trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return "", errors.New("invalid Hub URL")
	}
	return u.Scheme + "://" + u.Host, nil
}

func (m *Manager) loadConfigLocked() {
	if m.db != nil {
		if raw, ok, err := m.db.GetSetting(hubConfigSettingKey); err == nil && ok && len(raw) > 0 {
			_ = json.Unmarshal(raw, &m.cfg)
		}
	}
	m.ensureKeypairLocked()
}

func (m *Manager) ensureKeypairLocked() {
	if m.cfg.PrivateKeyHex != "" {
		if rawPriv, err := hex.DecodeString(m.cfg.PrivateKeyHex); err == nil && len(rawPriv) == ed25519.PrivateKeySize {
			m.privKey = ed25519.PrivateKey(rawPriv)
			pub := m.privKey.Public().(ed25519.PublicKey)
			m.cfg.PublicKeyB64 = base64.RawURLEncoding.EncodeToString(pub)
			return
		}
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return
	}
	m.privKey = priv
	m.cfg.PrivateKeyHex = hex.EncodeToString(priv)
	m.cfg.PublicKeyB64 = base64.RawURLEncoding.EncodeToString(pub)
	m.saveConfigLocked()
}

func (m *Manager) saveConfigLocked() {
	if m.db == nil {
		return
	}
	if raw, err := json.Marshal(m.cfg); err == nil {
		_ = m.db.SetSetting(hubConfigSettingKey, raw)
	}
}

func (m *Manager) Start() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cfg.HubURL != "" && m.cfg.HostToken != "" {
		m.restartHubLoopLocked()
	}
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	if m.loopCancel != nil {
		m.loopCancel()
		m.loopCancel = nil
	}
	if m.pollCancel != nil {
		m.pollCancel()
		m.pollCancel = nil
	}
	peers := make([]*peerSession, 0, len(m.peers))
	for k, ps := range m.peers {
		peers = append(peers, ps)
		delete(m.peers, k)
	}
	m.mu.Unlock()

	for _, ps := range peers {
		_ = ps.pc.Close()
	}
}

func (m *Manager) Status() HubStatusSnapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	ice := m.cfg.CustomICEServers
	if ice == nil {
		ice = []ICEServerEntry{}
	}
	if m.pendingExpiresAt > 0 && time.Now().UnixMilli() > m.pendingExpiresAt {
		m.pendingUserCode = ""
		m.pendingVerifyURL = ""
		m.pendingExpiresAt = 0
	}
	return HubStatusSnapshot{
		Linked:           m.cfg.HubURL != "" && m.cfg.HostToken != "",
		Connected:        m.connected,
		HubURL:           m.cfg.HubURL,
		HostID:           m.cfg.HostID,
		OwnerUsername:    m.cfg.OwnerUsername,
		PublicKeyB64:     m.cfg.PublicKeyB64,
		CustomICEServers: ice,
		PendingUserCode:  m.pendingUserCode,
		PendingVerifyURL: m.pendingVerifyURL,
		PendingExpiresAt: m.pendingExpiresAt,
		LastError:        m.lastError,
		ActiveP2PPeers:   len(m.peers),
		RelaySettings:    m.relaySettings,
	}
}

func (m *Manager) UpdateCustomICEServers(entries []ICEServerEntry) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cfg.CustomICEServers = entries
	m.saveConfigLocked()
}

// LinkDirect configures Hub credentials directly (useful for programmatic setups & integration tests).
func (m *Manager) LinkDirect(hubURL, hostID, hostToken, ownerUsername string) error {
	norm, err := normalizeHubURL(hubURL)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cfg.HubURL = norm
	m.cfg.HostID = hostID
	m.cfg.HostToken = hostToken
	m.cfg.OwnerUsername = ownerUsername
	m.lastError = ""
	m.saveConfigLocked()
	m.restartHubLoopLocked()
	return nil
}

func (m *Manager) PublicKeyB64() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.ensureKeypairLocked()
	return m.cfg.PublicKeyB64
}

func (m *Manager) StartDeviceLink(ctx context.Context, rawHubURL string) (userCode string, verifyURL string, expiresAt int64, err error) {
	normHub, err := normalizeHubURL(rawHubURL)
	if err != nil {
		return "", "", 0, err
	}

	m.mu.Lock()
	m.ensureKeypairLocked()
	pubKey := m.cfg.PublicKeyB64
	if m.pollCancel != nil {
		m.pollCancel()
		m.pollCancel = nil
	}
	m.mu.Unlock()

	hostname, _ := os.Hostname()
	if hostname == "" {
		hostname = "Tako-PC"
	}

	reqBody, _ := json.Marshal(map[string]string{
		"hostname":   hostname,
		"os":         runtime.GOOS,
		"arch":       runtime.GOARCH,
		"version":    config.AppVersion,
		"public_key": pubKey,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, normHub+"/api/hub/v1/device/start", bytes.NewReader(reqBody))
	if err != nil {
		return "", "", 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", 0, fmt.Errorf("cannot reach Hub at %s: %w", normHub, err)
	}
	defer resp.Body.Close()

	var started struct {
		DeviceCode string `json:"device_code"`
		UserCode   string `json:"user_code"`
		ExpiresAt  int64  `json:"expires_at"`
		Error      *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&started)
	if resp.StatusCode != http.StatusOK || started.DeviceCode == "" {
		msg := fmt.Sprintf("HTTP %d", resp.StatusCode)
		if started.Error != nil && started.Error.Message != "" {
			msg = started.Error.Message
		}
		return "", "", 0, errors.New(msg)
	}

	verifyURL = fmt.Sprintf("%s/?link=%s", normHub, url.QueryEscape(started.UserCode))

	pollCtx, pollCancel := context.WithCancel(context.Background())
	m.mu.Lock()
	m.cfg.HubURL = normHub
	m.saveConfigLocked()
	m.pendingUserCode = started.UserCode
	m.pendingVerifyURL = verifyURL
	m.pendingExpiresAt = started.ExpiresAt
	m.lastError = ""
	m.pollCancel = pollCancel
	m.mu.Unlock()

	go m.pollDeviceApprovalLoop(pollCtx, normHub, started.DeviceCode, started.ExpiresAt)
	return started.UserCode, verifyURL, started.ExpiresAt, nil
}

func (m *Manager) pollDeviceApprovalLoop(ctx context.Context, hubURL, deviceCode string, expiresAt int64) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if time.Now().UnixMilli() > expiresAt {
				m.mu.Lock()
				m.pendingUserCode = ""
				m.pendingVerifyURL = ""
				m.pendingExpiresAt = 0
				m.mu.Unlock()
				return
			}

			body, _ := json.Marshal(map[string]string{"device_code": deviceCode})
			pctx, cancel := context.WithTimeout(ctx, 6*time.Second)
			req, _ := http.NewRequestWithContext(pctx, http.MethodPost, hubURL+"/api/hub/v1/device/poll", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			resp, err := http.DefaultClient.Do(req)
			cancel()
			if err != nil {
				continue
			}

			var pollRes struct {
				Status        string `json:"status"`
				HostID        string `json:"host_id"`
				HostToken     string `json:"host_token"`
				OwnerUsername string `json:"owner_username"`
			}
			_ = json.NewDecoder(resp.Body).Decode(&pollRes)
			_ = resp.Body.Close()

			if pollRes.Status == "approved" && pollRes.HostToken != "" {
				m.mu.Lock()
				m.cfg.HubURL = hubURL
				m.cfg.HostID = pollRes.HostID
				m.cfg.HostToken = pollRes.HostToken
				m.cfg.OwnerUsername = pollRes.OwnerUsername
				m.pendingUserCode = ""
				m.pendingVerifyURL = ""
				m.pendingExpiresAt = 0
				m.lastError = ""
				m.saveConfigLocked()
				m.restartHubLoopLocked()
				m.mu.Unlock()
				return
			}
			if pollRes.Status == "expired" {
				m.mu.Lock()
				m.pendingUserCode = ""
				m.pendingVerifyURL = ""
				m.pendingExpiresAt = 0
				m.mu.Unlock()
				return
			}
		}
	}
}

func (m *Manager) DisconnectHub() {
	m.mu.Lock()
	if m.loopCancel != nil {
		m.loopCancel()
		m.loopCancel = nil
	}
	if m.pollCancel != nil {
		m.pollCancel()
		m.pollCancel = nil
	}
	m.connected = false
	m.cfg.HostID = ""
	m.cfg.HostToken = ""
	m.cfg.OwnerUsername = ""
	m.pendingUserCode = ""
	m.pendingVerifyURL = ""
	m.pendingExpiresAt = 0
	m.lastError = ""
	m.saveConfigLocked()
	m.mu.Unlock()
}

func (m *Manager) CreateQRInvite(ctx context.Context) (*QRInviteResult, error) {
	m.mu.Lock()
	hubURL := m.cfg.HubURL
	hostToken := m.cfg.HostToken
	m.mu.Unlock()
	if hubURL == "" || hostToken == "" {
		return nil, errors.New("this PC is not linked to a Tako Hub yet")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hubURL+"/api/hub/v1/host/invites", strings.NewReader(`{}`))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+hostToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var inv struct {
		InviteToken string `json:"invite_token"`
		HostID      string `json:"host_id"`
		HostName    string `json:"host_name"`
		PublicKey   string `json:"public_key"`
		ExpiresAt   int64  `json:"expires_at"`
		Error       *struct {
			Message string `json:"message"`
		} `json:"error,omitempty"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&inv)
	if resp.StatusCode != http.StatusOK || inv.InviteToken == "" {
		if inv.Error != nil && inv.Error.Message != "" {
			return nil, errors.New(inv.Error.Message)
		}
		return nil, fmt.Errorf("failed to create QR invite (HTTP %d)", resp.StatusCode)
	}

	offerJSON, _ := json.Marshal(map[string]any{
		"v":           1,
		"hub":         hubURL,
		"hostId":      inv.HostID,
		"hostName":    inv.HostName,
		"inviteToken": inv.InviteToken,
		"pubKey":      inv.PublicKey,
		"exp":         inv.ExpiresAt,
	})
	encodedOffer := base64.RawURLEncoding.EncodeToString(offerJSON)

	return &QRInviteResult{
		QRURL:       hubURL + "/#pair=" + encodedOffer,
		InviteToken: inv.InviteToken,
		HostID:      inv.HostID,
		HostName:    inv.HostName,
		PublicKey:   inv.PublicKey,
		ExpiresAt:   inv.ExpiresAt,
	}, nil
}

func (m *Manager) ListHubPairedDevices(ctx context.Context) (json.RawMessage, error) {
	m.mu.Lock()
	hubURL := m.cfg.HubURL
	hostToken := m.cfg.HostToken
	m.mu.Unlock()
	if hubURL == "" || hostToken == "" {
		return json.RawMessage(`{"items":[]}`), nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, hubURL+"/api/hub/v1/host/devices", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+hostToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	return buf.Bytes(), nil
}

func (m *Manager) RevokeHubPairedDevice(ctx context.Context, devID string) error {
	m.mu.Lock()
	hubURL := m.cfg.HubURL
	hostToken := m.cfg.HostToken
	m.mu.Unlock()
	if hubURL == "" || hostToken == "" {
		return errors.New("not linked to Hub")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, hubURL+"/api/hub/v1/host/devices/"+url.PathEscape(devID), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+hostToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return fmt.Errorf("revoke failed (HTTP %d)", resp.StatusCode)
	}
	return nil
}

func (m *Manager) restartHubLoopLocked() {
	if m.closed {
		return
	}
	if m.loopCancel != nil {
		m.loopCancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	m.loopCancel = cancel
	hubURL := m.cfg.HubURL
	hostToken := m.cfg.HostToken
	go m.runHubSignalingLoop(ctx, hubURL, hostToken)
}

func (m *Manager) runHubSignalingLoop(ctx context.Context, hubURL, hostToken string) {
	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		err := m.connectHubOnce(ctx, hubURL, hostToken)
		m.mu.Lock()
		m.connected = false
		if err != nil && ctx.Err() == nil {
			m.lastError = err.Error()
		}
		m.mu.Unlock()

		if ctx.Err() != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
			if backoff < 20*time.Second {
				backoff *= 2
			}
		}
	}
}

func toWebSocketScheme(httpOrigin string) string {
	if strings.HasPrefix(httpOrigin, "https://") {
		return "wss://" + strings.TrimPrefix(httpOrigin, "https://")
	}
	if strings.HasPrefix(httpOrigin, "http://") {
		return "ws://" + strings.TrimPrefix(httpOrigin, "http://")
	}
	return "wss://" + httpOrigin
}

func (m *Manager) connectHubOnce(ctx context.Context, hubURL, hostToken string) error {
	wsURL := toWebSocketScheme(hubURL) + "/api/hub/v1/ws/host"
	hdr := make(http.Header)
	hdr.Set("Authorization", "Bearer "+hostToken)

	dialCtx, dialCancel := context.WithTimeout(ctx, 12*time.Second)
	conn, resp, err := websocket.Dial(dialCtx, wsURL, &websocket.DialOptions{HTTPHeader: hdr})
	dialCancel()
	if err != nil {
		if resp != nil && resp.StatusCode == http.StatusUnauthorized {
			return errors.New("host token rejected by Hub — please re-link this PC")
		}
		return err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(256 * 1024)
	connectionCtx, connectionCancel := context.WithCancel(ctx)
	defer connectionCancel()
	ctx = connectionCtx

	m.mu.Lock()
	m.connected = true
	m.lastError = ""
	m.mu.Unlock()

	var wsWriteMu sync.Mutex
	sendWS := func(env signalEnvelope) error {
		b, mErr := json.Marshal(env)
		if mErr != nil {
			return mErr
		}
		wsWriteMu.Lock()
		defer wsWriteMu.Unlock()
		wctx, cancel := context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
		return conn.Write(wctx, websocket.MessageText, b)
	}

	sendPresence := func() {
		termCount := 0
		if m.countTerminalsFn != nil {
			termCount = m.countTerminalsFn()
		}
		_ = sendWS(signalEnvelope{
			Type:            "presence",
			ActiveTerminals: termCount,
			Version:         config.AppVersion,
			RelayVersion:    1,
			RoutesVersion:   1,
		})
	}
	sendPresence()
	m.mu.Lock()
	directKey := append(ed25519.PrivateKey(nil), m.privKey...)
	directHost := m.cfg.HostID
	directPolicy := m.relaySettings
	m.mu.Unlock()
	var direct *directRouteServer
	defer func() {
		if direct != nil {
			direct.close()
		}
	}()
	relays := make(map[string]*relaySession)
	defer func() {
		m.mu.Lock()
		var leased []*peerSession
		for id, peer := range m.peers {
			if peer.leased {
				leased = append(leased, peer)
				delete(m.peers, id)
			}
		}
		m.liveLeases = make(map[string]bool)
		m.mu.Unlock()
		for _, peer := range leased {
			_ = peer.pc.Close()
		}
		for _, relay := range relays {
			relay.close()
		}
	}()

	presenceDone := make(chan struct{})
	defer close(presenceDone)
	go func() {
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-presenceDone:
				return
			case <-ticker.C:
				sendPresence()
			}
		}
	}()

	for {
		_, data, rErr := conn.Read(ctx)
		if rErr != nil {
			return rErr
		}
		var env signalEnvelope
		if json.Unmarshal(data, &env) != nil {
			continue
		}
		switch env.Type {
		case "relay.policy":
			if env.RelaySettings != nil && env.RelaySettings.Validate() == nil {
				m.mu.Lock()
				m.relaySettings = *env.RelaySettings
				m.mu.Unlock()
			}
		case "relay.offer":
			policy := relayconfig.Default()
			if env.RelaySettings != nil {
				policy = *env.RelaySettings
			}
			if policy.Validate() != nil || !policy.Enabled {
				_ = sendWS(signalEnvelope{Type: "relay.error", SessionID: env.SessionID, Error: "Hub relay disabled"})
				continue
			}
			m.mu.Lock()
			m.relaySettings = policy
			m.mu.Unlock()
			if m.authMgr == nil || m.getHandler == nil {
				continue
			}
			m.mu.Lock()
			oldPeer := m.peers[env.SessionID]
			delete(m.peers, env.SessionID)
			m.mu.Unlock()
			if oldPeer != nil {
				_ = oldPeer.pc.Close()
			}
			if previous := relays[env.SessionID]; previous != nil {
				previous.close()
				delete(relays, env.SessionID)
			}
			// Bound a host's concurrent relay clients, including idle authenticated clients.
			if len(relays) >= 16 {
				_ = sendWS(signalEnvelope{Type: "relay.error", SessionID: env.SessionID, Error: "relay capacity reached"})
				continue
			}
			m.mu.Lock()
			key := append(ed25519.PrivateKey(nil), m.privKey...)
			hostID := m.cfg.HostID
			m.mu.Unlock()
			cipher, answer, err := acceptRelayHandshake(hostID, env, key)
			if err != nil {
				_ = sendWS(signalEnvelope{Type: "relay.error", SessionID: env.SessionID, Error: "relay handshake rejected"})
				continue
			}
			cookie, err := m.authMgr.CreateDeviceSession("@p2p")
			if err != nil || m.getHandler() == nil {
				_ = sendWS(signalEnvelope{Type: "relay.error", SessionID: env.SessionID, Error: "host handler not ready"})
				continue
			}
			relay := newRelaySession(ctx, env.SessionID, cipher, m.getHandler(), cookie, sendWS, policy)
			relays[env.SessionID] = relay
			if sendWS(answer) != nil {
				relay.close()
			}
		case "relay.ack":
			if relay := relays[env.SessionID]; relay != nil {
				if !relay.acknowledge(env.Counter) {
					relay.close()
					delete(relays, env.SessionID)
				}
			}
		case "relay.data":
			if relay := relays[env.SessionID]; relay != nil {
				if relay.receive(env) != nil {
					relay.close()
					delete(relays, env.SessionID)
					_ = sendWS(signalEnvelope{Type: "relay.error", SessionID: env.SessionID, Error: "invalid relay stream"})
				}
			}
		case "route.offer":
			if direct == nil && m.authMgr != nil && m.getHandler != nil {
				direct, _ = newDirectRouteServer(ctx, directHost, hubURL, directKey, m.getHandler(), m.authMgr, directPolicy, m.db)
			}
			if direct != nil && direct.authorize(env.SessionID) {
				go func(router *directRouteServer, request signalEnvelope) {
					if answer, err := router.offer(request); err == nil {
						_ = sendWS(answer)
					}
				}(direct, env)
			}
		case "relay.close":
			m.mu.Lock()
			delete(m.liveLeases, env.SessionID)
			m.mu.Unlock()
			if direct != nil {
				direct.revoke(env.SessionID)
			}
			m.mu.Lock()
			peer := m.peers[env.SessionID]
			if peer != nil && peer.leased {
				delete(m.peers, env.SessionID)
			}
			m.mu.Unlock()
			if peer != nil && peer.leased {
				_ = peer.pc.Close()
			}
			if relay := relays[env.SessionID]; relay != nil {
				relay.close()
				delete(relays, env.SessionID)
			}
		case "signal.offer":
			if env.Lease {
				m.mu.Lock()
				if m.liveLeases == nil {
					m.liveLeases = map[string]bool{}
				}
				m.liveLeases[env.SessionID] = true
				m.mu.Unlock()
			}
			go m.handleIncomingWebRTCOffer(ctx, env, sendWS)
		case "signal.candidate":
			m.handleIncomingCandidate(env)
		}
	}
}

func (m *Manager) buildWebRTCConfig() webrtc.Configuration {
	m.mu.Lock()
	custom := append([]ICEServerEntry(nil), m.cfg.CustomICEServers...)
	m.mu.Unlock()

	servers := []webrtc.ICEServer{
		{URLs: []string{"stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"}},
	}
	for _, entry := range custom {
		if len(entry.URLs) == 0 {
			continue
		}
		s := webrtc.ICEServer{URLs: entry.URLs}
		if entry.Username != "" || entry.Credential != "" {
			s.Username = entry.Username
			s.Credential = entry.Credential
			s.CredentialType = webrtc.ICECredentialTypePassword
		}
		servers = append(servers, s)
	}
	return webrtc.Configuration{ICEServers: servers}
}

func (m *Manager) handleIncomingWebRTCOffer(
	ctx context.Context,
	env signalEnvelope,
	sendWS func(signalEnvelope) error,
) {
	if env.SessionID == "" || env.SDP == "" {
		return
	}
	apiHandler := m.getHandler()
	if apiHandler == nil || m.authMgr == nil {
		_ = sendWS(signalEnvelope{Type: "signal.error", SessionID: env.SessionID, Error: "host handler not ready"})
		return
	}

	p2pCookie, err := m.authMgr.CreateDeviceSession("@p2p")
	if err != nil {
		_ = sendWS(signalEnvelope{Type: "signal.error", SessionID: env.SessionID, Error: "session creation failed"})
		return
	}

	pc, err := webrtc.NewPeerConnection(m.buildWebRTCConfig())
	if err != nil {
		_ = sendWS(signalEnvelope{Type: "signal.error", SessionID: env.SessionID, Error: err.Error()})
		return
	}

	ps := &peerSession{leased: env.Lease, pc: pc}
	m.mu.Lock()
	if env.Lease && !m.liveLeases[env.SessionID] {
		m.mu.Unlock()
		_ = pc.Close()
		return
	}
	if prev := m.peers[env.SessionID]; prev != nil {
		_ = prev.pc.Close()
	}
	m.peers[env.SessionID] = ps
	privKey := m.privKey
	m.mu.Unlock()

	cleanup := func() {
		m.mu.Lock()
		if m.peers[env.SessionID] == ps {
			delete(m.peers, env.SessionID)
		}
		m.mu.Unlock()
		_ = pc.Close()
	}

	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateFailed,
			webrtc.PeerConnectionStateClosed,
			webrtc.PeerConnectionStateDisconnected:
			if state == webrtc.PeerConnectionStateDisconnected {
				// Give transient ICE mobility handoff 6 seconds before tearing down
				go func() {
					time.Sleep(6 * time.Second)
					if pc.ConnectionState() == webrtc.PeerConnectionStateDisconnected ||
						pc.ConnectionState() == webrtc.PeerConnectionStateFailed {
						cleanup()
					}
				}()
				return
			}
			cleanup()
		}
	})

	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		rawCand, mErr := json.Marshal(c.ToJSON())
		if mErr != nil {
			return
		}
		_ = sendWS(signalEnvelope{
			Type:      "signal.candidate",
			SessionID: env.SessionID,
			Candidate: rawCand,
		})
	})

	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		label := dc.Label()
		if label == "tako-rpc" {
			attachRPCDataChannel(dc, apiHandler, p2pCookie)
		} else if strings.HasPrefix(label, "tako-ws:") {
			wsPath := strings.TrimPrefix(label, "tako-ws:")
			attachWSBridgeDataChannel(dc, wsPath, apiHandler, p2pCookie)
		}
	})

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeOffer,
		SDP:  env.SDP,
	}); err != nil {
		cleanup()
		_ = sendWS(signalEnvelope{Type: "signal.error", SessionID: env.SessionID, Error: err.Error()})
		return
	}

	ps.mu.Lock()
	ps.remoteDescReady = true
	queued := ps.queuedCandidates
	ps.queuedCandidates = nil
	ps.mu.Unlock()
	for _, cand := range queued {
		_ = pc.AddICECandidate(cand)
	}

	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		cleanup()
		_ = sendWS(signalEnvelope{Type: "signal.error", SessionID: env.SessionID, Error: err.Error()})
		return
	}
	if err := pc.SetLocalDescription(answer); err != nil {
		cleanup()
		_ = sendWS(signalEnvelope{Type: "signal.error", SessionID: env.SessionID, Error: err.Error()})
		return
	}

	var sigB64 string
	if len(privKey) == ed25519.PrivateKeySize {
		sig := ed25519.Sign(privKey, []byte(env.SDP+"\n"+answer.SDP))
		sigB64 = base64.RawURLEncoding.EncodeToString(sig)
	}

	_ = sendWS(signalEnvelope{
		Type:      "signal.answer",
		SessionID: env.SessionID,
		SDP:       answer.SDP,
		Signature: sigB64,
	})
	_ = ctx
}

func (m *Manager) handleIncomingCandidate(env signalEnvelope) {
	if env.SessionID == "" || len(env.Candidate) == 0 {
		return
	}
	var cand webrtc.ICECandidateInit
	if json.Unmarshal(env.Candidate, &cand) != nil || cand.Candidate == "" {
		return
	}

	m.mu.Lock()
	ps := m.peers[env.SessionID]
	m.mu.Unlock()
	if ps == nil {
		return
	}

	ps.mu.Lock()
	if !ps.remoteDescReady {
		ps.queuedCandidates = append(ps.queuedCandidates, cand)
		ps.mu.Unlock()
		return
	}
	ps.mu.Unlock()

	_ = ps.pc.AddICECandidate(cand)
}
