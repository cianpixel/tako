package p2p_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/tako-dev/tako/internal/auth"
	"github.com/tako-dev/tako/internal/hub"
	"github.com/tako-dev/tako/internal/p2p"
)

func TestEndToEndHubAndDirectWebRTCP2P(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// 1. Spin up an in-process Tako Hub with locked public signup & random admin bootstrap
	hubDBPath := filepath.Join(t.TempDir(), "hub.db")
	hubStore, err := hub.OpenStore(hubDBPath)
	if err != nil {
		t.Fatalf("OpenStore failed: %v", err)
	}
	defer hubStore.Close()

	adminUser, adminPass, created, err := hubStore.BootstrapDefaultAdmin("", "")
	if err != nil || !created || len(adminPass) < 16 {
		t.Fatalf("BootstrapDefaultAdmin unexpected result: user=%q len=%d created=%v err=%v", adminUser, len(adminPass), created, err)
	}

	hubSrv := hub.NewServer(hubStore, hub.Config{
		DefaultICEServers: []hub.ICEServerConfig{},
	})
	hubHTTP := httptest.NewServer(hubSrv.Handler())
	defer hubHTTP.Close()

	// Verify /api/v1/health on standalone Hub returns 404 HUB_ONLY (never SPA HTML!)
	healthProbeResp, err := http.Get(hubHTTP.URL + "/api/v1/health")
	if err != nil {
		t.Fatalf("probe /api/v1/health failed: %v", err)
	}
	healthProbeResp.Body.Close()
	if healthProbeResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on Hub /api/v1/health, got %d", healthProbeResp.StatusCode)
	}

	// 2. Spin up simulated PC Tako Daemon API + Auth + P2P Manager
	authMgr, err := auth.NewManager(t.TempDir(), []string{"127.0.0.1:47821"})
	if err != nil {
		t.Fatalf("auth.NewManager failed: %v", err)
	}

	apiMux := http.NewServeMux()
	apiMux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok","p2p_verified":true}`))
	})
	apiMux.HandleFunc("GET /api/v1/events", func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer ws.CloseNow()
		_ = ws.Write(r.Context(), websocket.MessageText, []byte(`{"type":"terminal.ready","sequence":1}`))
		_, echo, err := ws.Read(r.Context())
		if err == nil {
			_ = ws.Write(r.Context(), websocket.MessageText, echo)
		}
		time.Sleep(150 * time.Millisecond)
	})
	guardedAPI := authMgr.GuardMiddleware(apiMux)

	p2pMgr := p2p.NewManager(nil, authMgr, func() http.Handler { return guardedAPI }, func() int { return 3 })
	defer p2pMgr.Close()

	// 3. Start Device Link Flow on PC, log into Hub as admin, and approve PC
	userCode, _, _, err := p2pMgr.StartDeviceLink(ctx, hubHTTP.URL)
	if err != nil {
		t.Fatalf("StartDeviceLink failed: %v", err)
	}

	loginBody, _ := json.Marshal(map[string]string{"username": adminUser, "password": adminPass})
	loginResp, err := http.Post(hubHTTP.URL+"/api/hub/v1/auth/login", "application/json", bytes.NewReader(loginBody))
	if err != nil || loginResp.StatusCode != http.StatusOK {
		t.Fatalf("Hub admin login failed: status=%v err=%v", loginResp, err)
	}
	var loginData struct {
		SessionToken string `json:"session_token"`
	}
	_ = json.NewDecoder(loginResp.Body).Decode(&loginData)
	loginResp.Body.Close()

	approveBody, _ := json.Marshal(map[string]string{
		"user_code":    userCode,
		"display_name": "Dev Workstation",
	})
	approveReq, _ := http.NewRequest(http.MethodPost, hubHTTP.URL+"/api/hub/v1/device/approve", bytes.NewReader(approveBody))
	approveReq.Header.Set("Content-Type", "application/json")
	approveReq.Header.Set("Authorization", "Bearer "+loginData.SessionToken)
	approveResp, err := http.DefaultClient.Do(approveReq)
	if err != nil || approveResp.StatusCode != http.StatusOK {
		t.Fatalf("approveDeviceLink failed: resp=%v err=%v", approveResp, err)
	}
	approveResp.Body.Close()

	// Wait for PC P2P Manager to poll approval and connect presence WebSocket to Hub
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		st := p2pMgr.Status()
		if st.Linked && st.Connected {
			break
		}
		time.Sleep(80 * time.Millisecond)
	}
	st := p2pMgr.Status()
	if !st.Linked || !st.Connected {
		t.Fatalf("expected PC P2P manager linked & connected, got %+v", st)
	}

	// 4. Generate QR Invite on PC & redeem from unauthenticated Phone (Zero-Login QR Flow!)
	invite, err := p2pMgr.CreateQRInvite(ctx)
	if err != nil {
		t.Fatalf("CreateQRInvite failed: %v", err)
	}
	if !strings.Contains(invite.QRURL, "#pair=") {
		t.Fatalf("expected #pair= in QR URL, got %q", invite.QRURL)
	}

	redeemBody, _ := json.Marshal(map[string]string{
		"invite_token": invite.InviteToken,
		"device_name":  "iPhone Safari",
	})
	redeemResp, err := http.Post(hubHTTP.URL+"/api/hub/v1/pair/redeem", "application/json", bytes.NewReader(redeemBody))
	if err != nil || (redeemResp.StatusCode != http.StatusCreated && redeemResp.StatusCode != http.StatusOK) {
		t.Fatalf("pair/redeem failed: resp=%v err=%v", redeemResp, err)
	}
	var redeemData struct {
		ResumeToken string `json:"resume_token"`
		Host        struct {
			ID        string `json:"id"`
			PublicKey string `json:"public_key"`
			Online    bool   `json:"online"`
		} `json:"host"`
	}
	_ = json.NewDecoder(redeemResp.Body).Decode(&redeemData)
	redeemResp.Body.Close()
	if !strings.HasPrefix(redeemData.ResumeToken, "thr_") || !redeemData.Host.Online {
		t.Fatalf("unexpected redeem payload: %+v", redeemData)
	}

	// 5. Verify Conflict-Free Merging: sending BOTH Hub Account session AND QR resume_token returns 1 deduplicated host!
	queryBody, _ := json.Marshal(map[string]any{
		"resume_tokens": []string{redeemData.ResumeToken},
	})
	queryReq, _ := http.NewRequest(http.MethodPost, hubHTTP.URL+"/api/hub/v1/hosts/query", bytes.NewReader(queryBody))
	queryReq.Header.Set("Content-Type", "application/json")
	queryReq.Header.Set("Authorization", "Bearer "+loginData.SessionToken)
	queryResp, err := http.DefaultClient.Do(queryReq)
	if err != nil || queryResp.StatusCode != http.StatusOK {
		t.Fatalf("hosts/query failed: resp=%v err=%v", queryResp, err)
	}
	var queryData struct {
		Hosts []struct {
			ID        string   `json:"id"`
			Online    bool     `json:"online"`
			AccessVia []string `json:"access_via"`
		} `json:"hosts"`
	}
	_ = json.NewDecoder(queryResp.Body).Decode(&queryData)
	queryResp.Body.Close()
	if len(queryData.Hosts) != 1 || len(queryData.Hosts[0].AccessVia) != 2 {
		t.Fatalf("expected 1 deduplicated host with both access_via=['account','qr'], got %+v", queryData.Hosts)
	}

	// 6. Establish Direct WebRTC PeerConnection using ONLY the Phone's QR resume_token (no Hub login!)
	wsURL := "ws" + strings.TrimPrefix(hubHTTP.URL, "http") +
		"/api/hub/v1/ws/signal?host_id=" + redeemData.Host.ID +
		"&resume_token=" + redeemData.ResumeToken +
		"&device_name=iPhone"
	sigWS, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial signal WS failed: %v", err)
	}
	defer sigWS.CloseNow()

	// Read signal.ready
	_, readyRaw, err := sigWS.Read(ctx)
	if err != nil {
		t.Fatalf("read signal.ready failed: %v", err)
	}
	if !strings.Contains(string(readyRaw), `"signal.ready"`) {
		t.Fatalf("unexpected initial signal frame: %s", string(readyRaw))
	}

	clientPC, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatalf("NewPeerConnection failed: %v", err)
	}
	defer clientPC.Close()

	rpcDC, err := clientPC.CreateDataChannel("tako-rpc", nil)
	if err != nil {
		t.Fatalf("CreateDataChannel tako-rpc failed: %v", err)
	}

	rpcOpened := make(chan struct{})
	rpcHeadCh := make(chan int, 1)
	rpcChunkCh := make(chan []byte, 4)
	rpcEndCh := make(chan struct{}, 1)

	rpcDC.OnOpen(func() { close(rpcOpened) })
	rpcDC.OnMessage(func(msg webrtc.DataChannelMessage) {
		if msg.IsString {
			var head struct {
				Type   string `json:"t"`
				Status int    `json:"status"`
			}
			_ = json.Unmarshal(msg.Data, &head)
			switch head.Type {
			case "res_head":
				rpcHeadCh <- head.Status
			case "res_end":
				rpcEndCh <- struct{}{}
			}
			return
		}
		if len(msg.Data) >= 5 && msg.Data[0] == 0x10 {
			seq := binary.BigEndian.Uint32(msg.Data[1:5])
			if seq == 42 {
				rpcChunkCh <- append([]byte(nil), msg.Data[5:]...)
			}
		}
	})

	var sigWriteMu chan struct{} = make(chan struct{}, 1)
	sigWriteMu <- struct{}{}
	sendSignal := func(v any) {
		<-sigWriteMu
		defer func() { sigWriteMu <- struct{}{} }()
		b, _ := json.Marshal(v)
		_ = sigWS.Write(ctx, websocket.MessageText, b)
	}

	clientPC.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		raw, _ := json.Marshal(c.ToJSON())
		sendSignal(map[string]any{
			"type":      "signal.candidate",
			"candidate": json.RawMessage(raw),
		})
	})

	offer, err := clientPC.CreateOffer(nil)
	if err != nil {
		t.Fatalf("CreateOffer failed: %v", err)
	}
	if err := clientPC.SetLocalDescription(offer); err != nil {
		t.Fatalf("SetLocalDescription failed: %v", err)
	}
	sendSignal(map[string]any{
		"type": "signal.offer",
		"sdp":  offer.SDP,
	})

	// Process signaling messages until answer + ICE candidates complete
	sigLoopCtx, sigLoopCancel := context.WithCancel(ctx)
	answerVerified := make(chan struct{})
	go func() {
		for {
			_, raw, rErr := sigWS.Read(sigLoopCtx)
			if rErr != nil {
				return
			}
			var env struct {
				Type      string          `json:"type"`
				SDP       string          `json:"sdp"`
				Signature string          `json:"signature"`
				Candidate json.RawMessage `json:"candidate"`
			}
			if json.Unmarshal(raw, &env) != nil {
				continue
			}
			switch env.Type {
			case "signal.answer":
				pubBytes, _ := base64.RawURLEncoding.DecodeString(redeemData.Host.PublicKey)
				sigBytes, _ := base64.RawURLEncoding.DecodeString(env.Signature)
				if !ed25519.Verify(pubBytes, []byte(offer.SDP+"\n"+env.SDP), sigBytes) {
					t.Errorf("Ed25519 host signature verification FAILED")
					return
				}
				_ = clientPC.SetRemoteDescription(webrtc.SessionDescription{
					Type: webrtc.SDPTypeAnswer,
					SDP:  env.SDP,
				})
				close(answerVerified)
			case "signal.candidate":
				var cand webrtc.ICECandidateInit
				if json.Unmarshal(env.Candidate, &cand) == nil && cand.Candidate != "" {
					_ = clientPC.AddICECandidate(cand)
				}
			}
		}
	}()

	select {
	case <-answerVerified:
	case <-ctx.Done():
		t.Fatal("timed out waiting for Ed25519-signed signal.answer")
	}

	select {
	case <-rpcOpened:
	case <-ctx.Done():
		t.Fatal("timed out waiting for direct P2P tako-rpc DataChannel to open")
	}

	// 7. Close the Hub Signaling WebSocket completely — proving ZERO data-plane relay through Hub!
	sigLoopCancel()
	_ = sigWS.Close(websocket.StatusNormalClosure, "p2p_established")

	// 8. Execute HTTP RPC directly over WebRTC DataChannel (`GET /api/v1/health`)
	reqPayload, _ := json.Marshal(map[string]any{
		"t":      "req",
		"seq":    42,
		"method": "GET",
		"path":   "/api/v1/health",
	})
	if err := rpcDC.SendText(string(reqPayload)); err != nil {
		t.Fatalf("rpcDC.SendText failed: %v", err)
	}

	var status int
	select {
	case status = <-rpcHeadCh:
	case <-ctx.Done():
		t.Fatal("timed out waiting for P2P HTTP response head")
	}
	if status != http.StatusOK {
		t.Fatalf("expected P2P HTTP 200 OK, got %d", status)
	}

	var bodyBuf bytes.Buffer
	doneReading := false
	for !doneReading {
		select {
		case chunk := <-rpcChunkCh:
			bodyBuf.Write(chunk)
		case <-rpcEndCh:
			// Drain any buffered chunk
			for len(rpcChunkCh) > 0 {
				bodyBuf.Write(<-rpcChunkCh)
			}
			doneReading = true
		case <-ctx.Done():
			t.Fatal("timed out waiting for P2P HTTP response end")
		}
	}
	if !strings.Contains(bodyBuf.String(), `"p2p_verified":true`) {
		t.Fatalf("unexpected P2P HTTP body: %s", bodyBuf.String())
	}

	// 9. Open a realtime WebSocket bridge DataChannel (`tako-ws:/api/v1/events`) directly over P2P!
	wsBridgeDC, err := clientPC.CreateDataChannel("tako-ws:/api/v1/events", nil)
	if err != nil {
		t.Fatalf("CreateDataChannel tako-ws failed: %v", err)
	}
	wsBridgeMsgCh := make(chan string, 4)
	wsBridgeClosedCh := make(chan struct{})
	wsBridgeDC.OnClose(func() {
		t.Logf("wsBridgeDC closed")
		close(wsBridgeClosedCh)
	})
	wsBridgeDC.OnMessage(func(msg webrtc.DataChannelMessage) {
		t.Logf("wsBridgeDC message: %s", string(msg.Data))
		wsBridgeMsgCh <- string(msg.Data)
	})
	if wsBridgeDC.ReadyState() == webrtc.DataChannelStateOpen {
		t.Logf("wsBridgeDC already open")
		_ = wsBridgeDC.SendText(`{"hello":"from_p2p_phone"}`)
	} else {
		wsBridgeDC.OnOpen(func() {
			t.Logf("wsBridgeDC OnOpen fired")
			_ = wsBridgeDC.SendText(`{"hello":"from_p2p_phone"}`)
		})
	}

	var msg1, msg2 string
	select {
	case msg1 = <-wsBridgeMsgCh:
	case <-wsBridgeClosedCh:
		t.Fatal("wsBridgeDC closed unexpectedly before msg1")
	case <-ctx.Done():
		t.Fatal("timed out waiting for P2P WebSocket msg1")
	}
	select {
	case msg2 = <-wsBridgeMsgCh:
	case <-ctx.Done():
		t.Fatal("timed out waiting for P2P WebSocket msg2")
	}
	if !strings.Contains(msg1, `"terminal.ready"`) || !strings.Contains(msg2, `"from_p2p_phone"`) {
		t.Fatalf("unexpected P2P WebSocket bridge frames: msg1=%q msg2=%q", msg1, msg2)
	}
}
