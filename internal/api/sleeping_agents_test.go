package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/cianpixel/tako/internal/storage"
)

func TestSleepingAgentPatchesKeepOtherPanesAndDeleteOnlyRequestedPane(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Server{DB: db}
	call := func(method, body string) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		s.handleSleepingAgents(recorder, httptest.NewRequest(method, "/", bytes.NewBufferString(body)))
		return recorder
	}
	if response := call(http.MethodPatch, `{"missing":null}`); response.Code != http.StatusOK || response.Body.String() != "{\"items\":{}}\n" {
		t.Fatalf("initial removal must not leave a null record: %d %s", response.Code, response.Body.String())
	}
	for _, body := range []string{
		`{"a":{"terminalId":"a","cwd":"C:/work","title":"A","provider":"codex","nativeSessionId":"one"}}`,
		`{"b":{"terminalId":"b","cwd":"C:/work","title":"B","provider":"antigravity","sessionId":"two"}}`,
		`{"a":null}`,
	} {
		if response := call(http.MethodPatch, body); response.Code != http.StatusOK {
			t.Fatalf("patch %s: %d %s", body, response.Code, response.Body.String())
		}
	}
	response := call(http.MethodGet, "")
	var data struct {
		Items map[string]sleepingAgentRecord `json:"items"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Items) != 1 || data.Items["b"].SessionID != "two" {
		t.Fatalf("unexpected records: %+v", data.Items)
	}
	if response := call(http.MethodPatch, `{"x":{"terminalId":"x","cwd":"C:/work","provider":"codex"}}`); response.Code != http.StatusBadRequest {
		t.Fatalf("missing identity accepted: %d", response.Code)
	}
}
