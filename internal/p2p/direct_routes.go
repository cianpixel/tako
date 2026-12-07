package p2p

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"sort"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/tako-dev/tako/internal/auth"
	"github.com/tako-dev/tako/internal/relayconfig"
	"github.com/tako-dev/tako/internal/storage"
)

type directRoute struct {
	URL    string `json:"url"`
	Kind   string `json:"kind"`
	Ticket string `json:"ticket"`
}
type routeGrant struct {
	session, key, nonce string
	expires             time.Time
}

// Grants travel over authenticated Hub signaling. They are one-use, short lived,
// and bound to the phone's ephemeral key: observing a plain LAN handshake does
// not grant an attacker a usable API session.
type directRouteServer struct {
	ctx          context.Context
	cancel       context.CancelFunc
	listener     net.Listener
	httpServer   *http.Server
	host, origin string
	key          ed25519.PrivateKey
	handler      http.Handler
	auth         *auth.Manager
	policy       relayconfig.Settings
	mu           sync.Mutex
	grants       map[string]routeGrant
	sockets      map[string]map[*websocket.Conn]struct{}
	leases       map[string]bool
	offered      map[string]bool
	routes       []directRoute
	warmup       chan struct{}
	offerSlots   chan struct{}
}

func newDirectRouteServer(ctx context.Context, host, origin string, key ed25519.PrivateKey, handler http.Handler, authMgr *auth.Manager, policy relayconfig.Settings, databases ...*storage.DB) (*directRouteServer, error) {
	listener, err := net.Listen("tcp4", "0.0.0.0:0")
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	d := &directRouteServer{ctx: ctx, cancel: cancel, listener: listener, host: host, origin: origin, key: key, handler: handler, auth: authMgr, policy: policy, grants: map[string]routeGrant{}, sockets: map[string]map[*websocket.Conn]struct{}{}, leases: map[string]bool{}, offered: map[string]bool{}}
	port := listener.Addr().(*net.TCPAddr).Port
	d.warmup = make(chan struct{})
	d.offerSlots = make(chan struct{}, 32)
	d.policy.BatchMS = 0
	d.routes = discoverDirectRoutes(port)
	d.httpServer = &http.Server{Handler: http.HandlerFunc(d.serve), ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192}
	go func() { _ = d.httpServer.Serve(listener) }()
	if len(databases) > 0 && databases[0] != nil {
		go func() { defer close(d.warmup); d.configureTailscale(databases[0]) }()
	} else {
		close(d.warmup)
	}
	return d, nil
}

func discoverDirectRoutes(port int) []directRoute {
	var routes []directRoute
	addresses, _ := net.InterfaceAddrs()
	seen := map[string]bool{}
	for _, address := range addresses {
		ip, _, err := net.ParseCIDR(address.String())
		if err != nil || ip.To4() == nil || ip.IsLoopback() {
			continue
		}
		kind := "lan"
		if auth.IsTailscaleIP(ip) {
			kind = "tailscale"
		} else if !ip.IsPrivate() {
			continue
		}
		value := "ws://" + net.JoinHostPort(ip.String(), fmt.Sprint(port)) + "/tako-route"
		if !seen[value] {
			routes = append(routes, directRoute{URL: value, Kind: kind})
			seen[value] = true
		}
	}
	sort.SliceStable(routes, func(i, j int) bool { return routes[i].Kind == "tailscale" && routes[j].Kind != "tailscale" })
	if len(routes) > 6 {
		routes = routes[:6]
	}
	return routes
}

func routeTranscript(host string, offer signalEnvelope, payload string) string {
	return "tako-routes-v1\n" + host + "\n" + offer.SessionID + "\n" + offer.PublicKey + "\n" + offer.Nonce + "\n" + payload
}

func (d *directRouteServer) offer(env signalEnvelope) (signalEnvelope, error) {
	// Validate the offered key and nonce before allocating any grants.
	pub, err := base64.RawURLEncoding.DecodeString(env.PublicKey)
	if err != nil || len(pub) != 65 {
		return signalEnvelope{}, errors.New("invalid route key")
	}
	nonce, err := base64.RawURLEncoding.DecodeString(env.Nonce)
	if err != nil || len(nonce) != 32 || env.SessionID == "" {
		return signalEnvelope{}, errors.New("invalid route nonce")
	}
	select {
	case d.offerSlots <- struct{}{}:
	default:
		return signalEnvelope{}, errors.New("route requests busy")
	}
	defer func() { <-d.offerSlots }()
	select {
	case <-d.ctx.Done():
		return signalEnvelope{}, d.ctx.Err()
	case <-d.warmup:
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ctx.Err() != nil || !d.leases[env.SessionID] || d.offered[env.SessionID] {
		return signalEnvelope{}, errors.New("route request unavailable")
	}
	now := time.Now()
	for token, grant := range d.grants {
		if now.After(grant.expires) {
			delete(d.grants, token)
		}
	}
	if len(d.grants) >= 224 {
		return signalEnvelope{}, errors.New("route capacity reached")
	}
	d.offered[env.SessionID] = true
	routes := append([]directRoute(nil), d.routes...)
	for i := range routes {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			return signalEnvelope{}, err
		}
		routes[i].Ticket = base64.RawURLEncoding.EncodeToString(raw)
		d.grants[routes[i].Ticket] = routeGrant{session: env.SessionID, key: env.PublicKey, nonce: env.Nonce, expires: now.Add(20 * time.Second)}
	}
	data, _ := json.Marshal(routes)
	payload := string(data)
	return signalEnvelope{Type: "route.answer", SessionID: env.SessionID, Payload: payload, Signature: base64.RawURLEncoding.EncodeToString(ed25519.Sign(d.key, []byte(routeTranscript(d.host, env, payload))))}, nil
}

func (d *directRouteServer) authorize(session string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.ctx.Err() != nil || session == "" || d.leases[session] || len(d.leases) >= 32 {
		return false
	}
	d.leases[session] = true
	return true
}

func (d *directRouteServer) revoke(session string) {
	d.mu.Lock()
	delete(d.leases, session)
	delete(d.offered, session)
	for token, grant := range d.grants {
		if grant.session == session {
			delete(d.grants, token)
		}
	}
	sockets := d.sockets[session]
	delete(d.sockets, session)
	d.mu.Unlock()
	for socket := range sockets {
		_ = socket.CloseNow()
	}
}
func (d *directRouteServer) close() {
	d.cancel()
	_ = d.httpServer.Close()
	d.mu.Lock()
	var sessions []string
	for session := range d.leases {
		sessions = append(sessions, session)
	}
	d.mu.Unlock()
	for _, session := range sessions {
		d.revoke(session)
	}
}

func (d *directRouteServer) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/tako-route" || r.Method != "GET" {
		http.NotFound(w, r)
		return
	}
	// No bearer token is accepted in a URL, cookie or header here. The sole
	// capability is a key-bound grant in the first frame on a Hub-origin socket.
	origin, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || origin.Scheme+"://"+origin.Host != d.origin {
		http.Error(w, "origin denied", http.StatusForbidden)
		return
	}
	socket, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer socket.CloseNow()
	socket.SetReadLimit(192 * 1024)
	handshakeCtx, cancel := context.WithTimeout(d.ctx, 4*time.Second)
	_, raw, err := socket.Read(handshakeCtx)
	cancel()
	if err != nil {
		return
	}
	var env signalEnvelope
	if json.Unmarshal(raw, &env) != nil || env.Type != "route.open" {
		return
	}
	d.mu.Lock()
	grant, ok := d.grants[env.Payload]
	if ok && time.Now().Before(grant.expires) && d.leases[grant.session] && grant.session == env.SessionID && grant.key == env.PublicKey && grant.nonce == env.Nonce {
		delete(d.grants, env.Payload)
		if d.sockets[grant.session] == nil {
			d.sockets[grant.session] = map[*websocket.Conn]struct{}{}
		}
		d.sockets[grant.session][socket] = struct{}{}
	} else {
		ok = false
	}
	d.mu.Unlock()
	if !ok {
		return
	}
	defer func() { d.mu.Lock(); delete(d.sockets[grant.session], socket); d.mu.Unlock() }()
	cipher, answer, err := acceptRelayHandshake(d.host, env, d.key)
	if err != nil {
		return
	}
	var writeMu sync.Mutex
	send := func(frame signalEnvelope) error {
		data, err := json.Marshal(frame)
		if err != nil {
			return err
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		ctx, cancel := context.WithTimeout(d.ctx, 8*time.Second)
		defer cancel()
		return socket.Write(ctx, websocket.MessageText, data)
	}
	if send(answer) != nil {
		return
	}
	cookie, err := d.auth.CreateDeviceSession("@p2p")
	if err != nil {
		return
	}
	relay := newRelaySession(d.ctx, env.SessionID, cipher, d.handler, cookie, send, d.policy)
	defer relay.close()
	stopClosing := context.AfterFunc(relay.ctx, func() { _ = socket.CloseNow() })
	defer stopClosing()
	for {
		_, data, err := socket.Read(d.ctx)
		if err != nil {
			return
		}
		var frame signalEnvelope
		if json.Unmarshal(data, &frame) != nil {
			return
		}
		switch frame.Type {
		case "relay.data":
			if relay.receive(frame) != nil {
				return
			}
		case "relay.ack":
			if !relay.acknowledge(frame.Counter) {
				return
			}
		default:
			return
		}
	}
}
