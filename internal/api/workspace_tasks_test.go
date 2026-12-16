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

func TestWorkspaceTaskRevisionPreventsLostEditsAndStaleDeletion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "tasks.sqlite")
	db, err := storage.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{DB: db}
	defer func() { s.DB.Close() }()
	call := func(method, id, body string) (int, []byte) {
		r := httptest.NewRequest(method, "/api/v1/tasks/"+id, bytes.NewBufferString(body))
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		s.handleWorkspaceTasks(w, r)
		return w.Code, w.Body.Bytes()
	}
	status, raw := call(http.MethodPost, "", `{"title":"Review changes","description":"Keep both edits","status":"todo","priority":"normal"}`)
	if status != 200 {
		t.Fatalf("create %d: %s", status, raw)
	}
	var original workspaceTask
	if json.Unmarshal(raw, &original) != nil || original.Revision != 1 {
		t.Fatalf("invalid created task: %s", raw)
	}
	edited := original
	edited.Status = "review"
	encoded, _ := json.Marshal(edited)
	status, raw = call(http.MethodPut, original.ID, string(encoded))
	if status != 200 {
		t.Fatalf("edit %d: %s", status, raw)
	}
	if status, _ = call(http.MethodPut, original.ID, string(encoded)); status != 409 {
		t.Fatalf("stale editor overwrote task: %d", status)
	}
	if status, _ = call(http.MethodDelete, original.ID, `{"revision":1}`); status != 409 {
		t.Fatalf("stale delete accepted: %d", status)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = storage.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s.DB = db
	status, raw = call(http.MethodGet, "", "")
	var list struct {
		Items []workspaceTask `json:"items"`
	}
	_ = json.Unmarshal(raw, &list)
	if status != 200 || len(list.Items) != 1 || list.Items[0].Revision != 2 || list.Items[0].Status != "review" {
		t.Fatalf("reopen lost committed edit: %s", raw)
	}
	status, _ = call(http.MethodDelete, original.ID, `{"revision":2}`)
	if status != 200 {
		t.Fatalf("current revision delete failed: %d", status)
	}
}
