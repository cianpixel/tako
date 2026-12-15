package hub

import (
	"net/http/httptest"
	"testing"
)

func TestSignalOrigin(t *testing.T) {
	for _, tc := range []struct {
		origin, configured string
		allowed            bool
	}{
		{"", "", true},
		{"https://hub.example", "", true},
		{"https://evil.example", "", false},
		{"null", "", false},
		{"https://hub.example.evil.example", "", false},
		{"https://hub.example/path", "", false},
		{"https://client.example", "https://client.example", true},
		{"https://evil.example", "https://client.example", false},
	} {
		req := httptest.NewRequest("GET", "https://hub.example/api/hub/v1/ws/signal", nil)
		req.Header.Set("Origin", tc.origin)
		server := &Server{Cfg: Config{CORSOrigin: tc.configured}}
		if got := server.allowedSignalOrigin(req); got != tc.allowed {
			t.Errorf("origin %q configured %q: got %v", tc.origin, tc.configured, got)
		}
		if !tc.allowed {
			rec := httptest.NewRecorder()
			server.handleClientSignalWS(rec, req)
			if rec.Code != 403 {
				t.Errorf("origin %q: status %d", tc.origin, rec.Code)
			}
		}
	}
}
