package hub

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestProbeHostsUpdatesPresenceAndHandlesReconnect(t *testing.T) {
	good := &activeHostConn{}
	bad := &activeHostConn{}
	old := &activeHostConn{}
	replacement := &activeHostConn{}
	s := &Server{hosts: map[string]*activeHostConn{"good": good, "bad": bad, "reconnected": old}}
	hosts := []HostRecord{{ID: "good"}, {ID: "bad"}, {ID: "reconnected"}, {ID: "offline"}}
	s.probeHosts(context.Background(), hosts, func(_ context.Context, c *activeHostConn) error {
		if c == old {
			s.mu.Lock()
			s.hosts["reconnected"] = replacement
			s.mu.Unlock()
			return errors.New("old connection closed")
		}
		if c == bad {
			return errors.New("no pong")
		}
		return nil
	})
	for _, tc := range []struct {
		id     string
		online bool
	}{{"good", true}, {"bad", false}, {"reconnected", true}, {"offline", false}} {
		h := HostRecord{ID: tc.id}
		s.decorateLiveHost(&h)
		if h.Online != tc.online {
			t.Fatalf("%s: online=%v", tc.id, h.Online)
		}
	}
	s.probeHosts(context.Background(), []HostRecord{{ID: "bad"}}, func(context.Context, *activeHostConn) error { return nil })
	if bad.unresponsive {
		t.Fatal("a successful ping did not restore online status")
	}
}

func TestProbeHostUsesLiveWebSocket(t *testing.T) {
	accepted := make(chan *websocket.Conn, 1)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		accepted <- conn
		_, _, _ = conn.Read(ctx)
	}))
	defer server.Close()
	client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseNow()
	go func() { _, _, _ = client.Read(ctx) }()
	host := &activeHostConn{ws: <-accepted}
	defer host.ws.CloseNow()
	s := &Server{hosts: map[string]*activeHostConn{"host": host}}
	s.probeHosts(ctx, []HostRecord{{ID: "host"}}, func(ctx context.Context, c *activeHostConn) error { return c.ws.Ping(ctx) })
	var result HostRecord
	result.ID = "host"
	s.decorateLiveHost(&result)
	if !result.Online {
		t.Fatal("responsive host marked offline")
	}
}

func TestProbeFailureDoesNotOverrideNewPresence(t *testing.T) {
	host := &activeHostConn{}
	s := &Server{hosts: map[string]*activeHostConn{"host": host}}
	s.probeHosts(context.Background(), []HostRecord{{ID: "host"}}, func(_ context.Context, _ *activeHostConn) error {
		s.mu.Lock()
		host.lastPresence = time.Now().Add(time.Second)
		s.mu.Unlock()
		return errors.New("late ping")
	})
	if host.unresponsive {
		t.Fatal("fresh presence was overridden by a failed ping")
	}
}
