//go:build p2p_network_tests

package p2p

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/relayconfig"
	"github.com/coder/websocket"
)

func TestDirectRouteGrantIsBoundOneUseAndRevocable(t *testing.T) {
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	authMgr, err := auth.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	handler := authMgr.GuardMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/health" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	d, err := newDirectRouteServer(context.Background(), "pc", "https://hub.example", private, handler, authMgr, relayconfig.Default())
	if err != nil {
		t.Fatal(err)
	}
	defer d.close()
	endpoint := "ws://127.0.0.1:" + fmt.Sprint(d.listener.Addr().(*net.TCPAddr).Port) + "/tako-route"
	d.routes = []directRoute{{URL: endpoint, Kind: "lan"}}
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, 32)
	_, _ = rand.Read(nonce)
	offer := signalEnvelope{FlowControl: "socket-v1", SessionID: "paired-phone", PublicKey: base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()), Nonce: base64.RawURLEncoding.EncodeToString(nonce)}
	if !d.authorize(offer.SessionID) {
		t.Fatal("lease rejected")
	}
	answer, err := d.offer(offer)
	if err != nil {
		t.Fatal(err)
	}
	signature, _ := base64.RawURLEncoding.DecodeString(answer.Signature)
	if !ed25519.Verify(pub, []byte(routeTranscript("pc", offer, answer.Payload)), signature) {
		t.Fatal("unsigned route list")
	}
	var routes []directRoute
	if json.Unmarshal([]byte(answer.Payload), &routes) != nil || len(routes) != 1 {
		t.Fatal("missing routes")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	dial := func(origin string) *websocket.Conn {
		t.Helper()
		socket, _, err := websocket.Dial(ctx, endpoint, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{origin}}})
		if err != nil {
			t.Fatal(err)
		}
		return socket
	}
	if socket, resp, err := websocket.Dial(ctx, endpoint, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{"https://evil.example"}}}); err == nil {
		socket.CloseNow()
		t.Fatal("foreign origin admitted")
	} else if resp == nil || resp.StatusCode != 403 {
		t.Fatal("expected origin denial")
	}
	open := offer
	open.Type = "route.open"
	open.Payload = routes[0].Ticket
	// A stolen ticket cannot be rebound to another ephemeral key/nonce.
	wrong := open
	wrong.Nonce = strings.Repeat("A", 43)
	socket := dial(d.origin)
	data, _ := json.Marshal(wrong)
	_ = socket.Write(ctx, websocket.MessageText, data)
	if _, _, err := socket.Read(ctx); err == nil {
		t.Fatal("unbound ticket admitted")
	}
	socket.CloseNow()
	socket = dial(d.origin)
	defer socket.CloseNow()
	data, _ = json.Marshal(open)
	if err := socket.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatal(err)
	}
	_, data, err = socket.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var handshake signalEnvelope
	if json.Unmarshal(data, &handshake) != nil || handshake.Type != "relay.answer" {
		t.Fatal("missing handshake")
	}
	serverKeyBytes, _ := base64.RawURLEncoding.DecodeString(handshake.PublicKey)
	serverKey, err := ecdh.P256().NewPublicKey(serverKeyBytes)
	if err != nil {
		t.Fatal(err)
	}
	shared, err := key.ECDH(serverKey)
	if err != nil {
		t.Fatal(err)
	}
	hostCipher, err := makeRelayCipher(shared, relayTranscript("pc", offer.SessionID, offer.PublicKey, offer.Nonce, handshake.PublicKey))
	if err != nil {
		t.Fatal(err)
	}
	client := &relayCipher{tx: hostCipher.rx, rx: hostCipher.tx}
	send := func(kind byte, payload []byte) {
		t.Helper()
		record := make([]byte, 9+len(payload))
		record[0] = kind
		binary.BigEndian.PutUint32(record[1:5], 1)
		binary.BigEndian.PutUint32(record[5:9], uint32(len(payload)))
		copy(record[9:], payload)
		frame, err := client.seal(record)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(frame)
		if err := socket.Write(ctx, websocket.MessageText, data); err != nil {
			t.Fatal(err)
		}
	}
	send(relayOpen, []byte("tako-rpc"))
	send(relayText, []byte(`{"t":"req","seq":1,"method":"GET","path":"/api/v1/health","headers":{}}`))
	var plain []byte
	for !bytes.Contains(plain, []byte(`{"status":"ok"}`)) {
		_, data, err = socket.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var frame signalEnvelope
		if json.Unmarshal(data, &frame) != nil {
			t.Fatal("bad reply")
		}
		decoded, err := client.open(frame)
		if err != nil {
			t.Fatal(err)
		}
		plain = append(plain, decoded...)
	}
	// Replaying the consumed grant never opens a second session.
	replay := dial(d.origin)
	data, _ = json.Marshal(open)
	_ = replay.Write(ctx, websocket.MessageText, data)
	if _, _, err := replay.Read(ctx); err == nil {
		t.Fatal("ticket replay admitted")
	}
	replay.CloseNow()
	d.revoke(offer.SessionID)
	for {
		if _, _, err := socket.Read(ctx); err != nil {
			break
		}
	}
	closedOffer := offer
	closedOffer.SessionID = "closed-before-offer"
	if !d.authorize(closedOffer.SessionID) {
		t.Fatal("cannot register pending lease")
	}
	d.revoke(closedOffer.SessionID)
	if _, err := d.offer(closedOffer); err == nil {
		t.Fatal("late offer restored a revoked lease")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.leases[offer.SessionID] || len(d.grants) != 0 {
		t.Fatal("revocation retained access")
	}
}
