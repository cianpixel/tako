//go:build p2p_network_tests

package p2p

import (
	"bytes"
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
)

func TestWSBridgeStreamsLargeTerminalReplay(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var settings webrtc.SettingEngine
	settings.SetSCTPMaxMessageSize(65536) // Browser-compatible message limit.
	api := webrtc.NewAPI(webrtc.WithSettingEngine(settings))
	phone, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer phone.Close()
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()

	replay := bytes.Repeat([]byte("codex terminal output\r\n"), 100000)[:2<<20]
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer c.CloseNow()
		if c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"hello"}`)) != nil {
			return
		}
		if c.Write(r.Context(), websocket.MessageBinary, replay) != nil {
			return
		}
		if c.Write(r.Context(), websocket.MessageText, []byte(`{"type":"replay_end"}`)) != nil {
			return
		}
		_, _, _ = c.Read(r.Context())
	})
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		attachWSBridgeDataChannel(dc, "/api/v1/terminals/test/stream", handler, "test-cookie")
	})
	dc, err := phone.CreateDataChannel("tako-ws:/api/v1/terminals/test/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	messages := make(chan webrtc.DataChannelMessage, 256)
	closed := make(chan struct{})
	dc.OnMessage(func(msg webrtc.DataChannelMessage) { messages <- msg })
	dc.OnClose(func() { close(closed) })
	offer, err := phone.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gatherPhone := webrtc.GatheringCompletePromise(phone)
	if err = phone.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gatherPhone:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if err = pc.SetRemoteDescription(*phone.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gatherPC := webrtc.GatheringCompletePromise(pc)
	if err = pc.SetLocalDescription(answer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gatherPC:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if err = phone.SetRemoteDescription(*pc.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	var received bytes.Buffer
	hello := false
	for {
		select {
		case msg := <-messages:
			if msg.IsString {
				switch string(msg.Data) {
				case `{"type":"hello"}`:
					hello = true
				case `{"type":"replay_end"}`:
					if !hello || !bytes.Equal(received.Bytes(), replay) {
						t.Fatalf("incomplete replay: hello=%v bytes=%d/%d", hello, received.Len(), len(replay))
					}
					return
				}
			} else {
				if len(msg.Data) > 32*1024 {
					t.Fatalf("oversized terminal chunk: %d", len(msg.Data))
				}
				received.Write(msg.Data)
			}
		case <-closed:
			t.Fatalf("terminal channel closed mid-replay: hello=%v bytes=%d/%d", hello, received.Len(), len(replay))
		case <-ctx.Done():
			t.Fatalf("terminal replay stalled: hello=%v bytes=%d/%d", hello, received.Len(), len(replay))
		}
	}
}
