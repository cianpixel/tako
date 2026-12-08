package hub

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/relayconfig"
)

func TestRelaySettingsAdminPersistenceAndValidation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "hub.db")
	store, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	name, password, _, err := store.BootstrapDefaultAdmin("", "")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := store.AuthenticatePassword(name, password)
	if err != nil {
		t.Fatal(err)
	}
	token, err := store.CreateUserSession(admin.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	visitor, err := store.UpsertGitHubUser("test-github", "test-user")
	if err != nil {
		t.Fatal(err)
	}
	visitorToken, err := store.CreateUserSession(visitor.ID, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(store, Config{}).Handler()
	call := func(method, path, credential string, body any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(body)
		request := httptest.NewRequest(method, path, bytes.NewReader(raw))
		if credential != "" {
			request.Header.Set("Authorization", "Bearer "+credential)
		}
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		return recorder
	}
	settings := relayconfig.Settings{Enabled: false, QueueLimitMiB: 2}
	if response := call("PUT", "/api/hub/v1/relay-settings", "", settings); response.Code != 401 {
		t.Fatalf("anonymous: %d", response.Code)
	}
	if response := call("PUT", "/api/hub/v1/relay-settings", visitorToken, settings); response.Code != 403 {
		t.Fatalf("visitor: %d", response.Code)
	}
	invalid := settings
	invalid.QueueLimitMiB = 0
	if response := call("PUT", "/api/hub/v1/relay-settings", token, invalid); response.Code != 400 {
		t.Fatalf("unbounded queue accepted: %d", response.Code)
	}
	if response := call("PUT", "/api/hub/v1/relay-settings", token, settings); response.Code != 200 {
		t.Fatalf("save: %d %s", response.Code, response.Body.String())
	}
	for _, credential := range []string{token, visitorToken} {
		response := call("GET", "/api/hub/v1/me", credential, nil)
		var me struct {
			Admin bool `json:"is_admin"`
		}
		_ = json.Unmarshal(response.Body.Bytes(), &me)
		if me.Admin != (credential == token) {
			t.Fatalf("incorrect admin status for session")
		}
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	got, err := store.RelaySettings()
	if err != nil || got != settings {
		t.Fatalf("not persisted: %+v %v", got, err)
	}
	recorder := httptest.NewRecorder()
	NewServer(store, Config{}).Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/hub/v1/config", nil))
	var config struct {
		Settings relayconfig.Settings `json:"relay_settings"`
	}
	_ = json.Unmarshal(recorder.Body.Bytes(), &config)
	if recorder.Code != 200 || config.Settings != settings {
		t.Fatalf("public settings: %d %+v", recorder.Code, config)
	}
}

func TestRemovingDirectWaitPreservesExistingDisabledRelayPolicy(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	_, err = store.db.Exec(`INSERT INTO hub_settings(key,value) VALUES('relay',?)`, `{"enabled":false,"p2p_timeout_ms":30000,"queue_limit_mib":2}`)
	if err != nil {
		t.Fatal(err)
	}
	settings, err := store.RelaySettings()
	if err != nil || settings.Enabled || settings.QueueLimitMiB != 2 {
		t.Fatalf("existing policy changed: %+v %v", settings, err)
	}
	raw, _ := json.Marshal(settings)
	if bytes.Contains(raw, []byte("p2p_timeout_ms")) {
		t.Fatalf("removed timing leaked into policy: %s", raw)
	}
}
