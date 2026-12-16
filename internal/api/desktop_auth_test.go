package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/cianpixel/tako/internal/auth"
)

func TestDesktopSessionRequiresLocalTokenAndInstallsCookieWithoutExpiry(t *testing.T) {
	manager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Auth: manager}
	issue := func(token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:47821/api/v1/auth/desktop-session", nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		out := httptest.NewRecorder()
		s.handleCreateDesktopSession(out, req)
		return out
	}
	if out := issue("wrong"); out.Code != http.StatusForbidden {
		t.Fatalf("invalid token: %d", out.Code)
	}
	response := issue(manager.LocalToken())
	var body struct {
		Session string `json:"session"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &body) != nil || body.Session == "" {
		t.Fatalf("session: %d %s", response.Code, response.Body.String())
	}
	second := issue(manager.LocalToken())
	var other struct {
		Session string `json:"session"`
	}
	if json.Unmarshal(second.Body.Bytes(), &other) != nil || other.Session != body.Session {
		t.Fatal("desktop credential changed within daemon lifetime")
	}
	install := func(origin, remote, session string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:47821/auth/desktop", nil)
		req.RemoteAddr = remote
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Tako-Desktop-Session", session)
		out := httptest.NewRecorder()
		s.handleDesktopSessionCookie(out, req)
		return out
	}
	for _, tc := range []struct{ origin, remote, session string }{
		{"https://evil.example", "127.0.0.1:1234", body.Session},
		{"http://127.0.0.1:47821", "192.168.1.20:1234", body.Session},
		{"http://127.0.0.1:47821", "127.0.0.1:1234", "wrong"},
	} {
		if out := install(tc.origin, tc.remote, tc.session); out.Code != http.StatusForbidden || len(out.Result().Cookies()) != 0 {
			t.Fatalf("unauthorized install: %d", out.Code)
		}
	}
	out := install("http://127.0.0.1:47821", "127.0.0.1:1234", body.Session)
	cookies := out.Result().Cookies()
	if out.Code != http.StatusNoContent || len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].MaxAge != 0 || !cookies[0].Expires.IsZero() {
		t.Fatalf("desktop cookie: %d %#v", out.Code, cookies)
	}
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47821/api/v1/health", nil)
	req.AddCookie(cookies[0])
	if !manager.AuthenticateLocalRequest(req) {
		t.Fatal("desktop cookie did not authenticate")
	}
	newManager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	if newManager.AuthenticateRequest(req, false) {
		t.Fatal("session survived daemon restart")
	}
}

func TestHubLinkAllowsBootstrapSessionButRejectsPairedDevice(t *testing.T) {
	manager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	code, err := manager.CreateBootstrapCode()
	if err != nil {
		t.Fatal(err)
	}
	local, ok := manager.ExchangeBootstrapCode(code)
	if !ok {
		t.Fatal("bootstrap failed")
	}
	paired, err := manager.CreateDeviceSession("@p2p")
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Auth: manager}
	for _, tc := range []struct {
		name, session string
		want          int
	}{
		{"bootstrap", local, http.StatusNotImplemented},
		{"paired", paired, http.StatusForbidden},
		{"unauthenticated", "", http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:47821/api/v1/remote/hub/connect", nil)
			if tc.session != "" {
				req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tc.session})
			}
			out := httptest.NewRecorder()
			s.handleHubConnect(out, req)
			if out.Code != tc.want {
				t.Fatalf("got %d, want %d", out.Code, tc.want)
			}
		})
	}
}

func TestWebUpdateAccessRequiresAuthenticatedSession(t *testing.T) {
	manager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := manager.CreateDeviceSession("@p2p")
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{Auth: manager}
	check := func(session string) bool {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:47821/api/v1/update", nil)
		if session != "" {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: session})
		}
		return s.requireUpdateAccess(httptest.NewRecorder(), req)
	}
	if !check(paired) {
		t.Fatal("authenticated P2P session was rejected")
	}
	if check("") || check("invalid") {
		t.Fatal("unauthenticated session was accepted")
	}
	manager.RevokeDeviceSessions("@p2p")
	if check(paired) {
		t.Fatal("revoked session was accepted")
	}
}

func TestWebUpdateProgressThroughPairedSession(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TAKO_HOME", dir)
	manager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	paired, err := manager.CreateDeviceSession("@p2p")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "web-update.log"), []byte("Downloading: 42% (42 / 100 bytes)\n"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &Server{Auth: manager}
	handler := manager.GuardMiddleware(http.HandlerFunc(s.handleLinuxUpdateProgress))
	request := func(cookie string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47821/api/v1/update/progress", nil)
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: cookie})
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		return out
	}
	if out := request(paired); out.Code != http.StatusOK || !strings.Contains(out.Body.String(), `"percent":42`) {
		t.Fatalf("paired response: %d %s", out.Code, out.Body.String())
	}
	manager.RevokeDeviceSessions("@p2p")
	if out := request(paired); out.Code == http.StatusOK {
		t.Fatal("revoked session could read update progress")
	}
	if out := request(""); out.Code == http.StatusOK {
		t.Fatal("anonymous request could read update progress")
	}
}

func TestWebUpdateProgressReadsResult(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TAKO_HOME", dir)
	manager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	server := &Server{Auth: manager}
	for _, tc := range []struct{ log, want string }{
		{"Downloading\n", "running"},
		{"done\nTAKO_UPDATE_EXIT=0\n", "finished"},
		{"failed\nTAKO_UPDATE_EXIT=1\n", "failed"},
	} {
		if err := os.WriteFile(filepath.Join(dir, "web-update.log"), []byte(tc.log), 0600); err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47821/api/v1/update/progress", nil)
		req.Header.Set("Authorization", "Bearer "+manager.LocalToken())
		out := httptest.NewRecorder()
		server.handleLinuxUpdateProgress(out, req)
		if out.Code != 200 || !strings.Contains(out.Body.String(), `"status":"`+tc.want+`"`) {
			t.Fatalf("result: %d %s", out.Code, out.Body.String())
		}
	}
}

func TestWebUpdateProgressIncludesDownloadSizes(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TAKO_HOME", dir)
	manager, err := auth.NewManager("127.0.0.1:47821", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "web-update.log"), []byte("Downloading: 10% (10 / 100 bytes)\nDownloading: 42% (42 / 100 bytes)\n"), 0600); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47821/api/v1/update/progress", nil)
	req.Header.Set("Authorization", "Bearer "+manager.LocalToken())
	out := httptest.NewRecorder()
	(&Server{Auth: manager}).handleLinuxUpdateProgress(out, req)
	var result struct {
		Percent    int `json:"percent"`
		Downloaded int `json:"downloaded"`
		Total      int `json:"total"`
	}
	if json.Unmarshal(out.Body.Bytes(), &result) != nil || result.Percent != 42 || result.Downloaded != 42 || result.Total != 100 {
		t.Fatalf("invalid progress: %s", out.Body.String())
	}
}
