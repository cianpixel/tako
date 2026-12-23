//go:build p2p_network_tests

package p2p

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/auth"
	"github.com/cianpixel/tako/internal/hub"
	"github.com/cianpixel/tako/internal/relayconfig"
	"github.com/coder/websocket"
)

// Executes the actual TypeScript controller and relay transport with WebRTC
// unavailable, against the real Go Hub, host manager and authenticated bridges.
func TestEncryptedRelayWithBrowserClient(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node is needed for the browser/Go protocol interoperability test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	store, err := hub.OpenStore(filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	userName, password, _, err := store.BootstrapDefaultAdmin("", "")
	if err != nil {
		t.Fatal(err)
	}
	user, err := store.AuthenticatePassword(userName, password)
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.CreateUserSession(user.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pubText := base64.RawURLEncoding.EncodeToString(pub)
	code, userCode, _, err := store.CreateDeviceCode("test-pc", "test", "test", "test", pubText)
	if err != nil {
		t.Fatal(err)
	}
	host, err := store.ApproveDeviceCode(user, userCode, "test-pc")
	if err != nil {
		t.Fatal(err)
	}
	approval, err := store.PollDeviceCode(code)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(hub.NewServer(store, hub.Config{}).Handler())
	defer server.Close()
	authMgr, err := auth.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	replay := bytes.Repeat([]byte("relay terminal output\r\n"), 100000)[:2<<20]
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/ui-bundle/manifest", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"build_id": "relay-test", "index_html": "<html><head></head><body></body></html>"})
	})
	mux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"status":"ok"}`)) })
	uiAsset := bytes.Repeat([]byte("// PC interface asset\n"), 60000)
	mux.HandleFunc("GET /api/v1/ui-bundle/asset", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript")
		_, _ = w.Write(uiAsset)
	})
	mux.HandleFunc("POST /api/v1/echo", func(w http.ResponseWriter, r *http.Request) { _, _ = io.Copy(w, r.Body) })
	mux.HandleFunc("GET /api/v1/terminals/test/stream", func(w http.ResponseWriter, r *http.Request) {
		socket, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer socket.CloseNow()
		socket.SetReadLimit(2 << 20)
		_ = socket.Write(r.Context(), websocket.MessageBinary, replay)
		for i := 0; i < 100; i++ {
			_ = socket.Write(r.Context(), websocket.MessageText, []byte(`{"t":"small-output"}`))
		}
		kind, input, err := socket.Read(r.Context())
		if err == nil {
			_ = socket.Write(r.Context(), kind, input)
			_ = socket.Write(r.Context(), websocket.MessageBinary, []byte("live output"))
		}
	})
	handler := authMgr.GuardMiddleware(mux)
	manager := NewManager(nil, authMgr, func() http.Handler { return handler }, nil)
	manager.cfg = PersistedHubConfig{HostID: host.ID}
	manager.privKey = private
	defer manager.Close()
	done := make(chan error, 1)
	go func() { done <- manager.connectHubOnce(ctx, server.URL, approval.IssuedHostToken) }()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("relay host did not shut down")
		}
	}()
	deadline := time.Now().Add(3 * time.Second)
	for !manager.Status().Connected && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	policy := relayconfig.Default()
	policy.QueueLimitMiB = 2
	if err := store.SaveRelaySettings(policy); err != nil {
		t.Fatal(err)
	}
	policyJSON, _ := json.Marshal(policy)
	command := exec.CommandContext(ctx, node, filepath.FromSlash("../../apps/ui/tests/relay.e2e-client.mjs"), server.URL, host.ID, pubText, token, string(policyJSON))
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("relay browser client: %v\n%s", err, output)
	}
	t.Log(string(output))
}
