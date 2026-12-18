package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/storage"
	"github.com/cianpixel/tako/internal/terminal"
)

func TestWorkspaceSleepCoordinator(t *testing.T) {
	terms := []terminal.Info{{ID: "a", CWD: "C:/Repo", Status: "running", NativeSessionID: "native", ActivityState: "done"}, {ID: "b", CWD: "C:/Repo", Status: "running"}}
	captures := map[string]*sleepingAgentRecord{"a": {TerminalID: "a", CWD: "c:\\repo", Provider: "codex", NativeSessionID: "native"}}
	var actions []string
	ports := workspaceSleepPorts{
		list: func() []terminal.Info { return terms },
		save: func(map[string]*sleepingAgentRecord) error { actions = append(actions, "save"); return nil },
		close: func(id string) error {
			actions = append(actions, "close:"+id)
			if id == "b" {
				return errors.New("close failed")
			}
			return nil
		},
	}
	result, err := executeWorkspaceSleep(ports, "C:/repo", []string{"b", "a"}, captures)
	if captures["a"].ActivityState != "done" {
		t.Fatalf("sleep discarded the host verdict: %+v", captures["a"])
	}
	if err != nil || result.Failure == "" || !reflect.DeepEqual(result.Closed, []string{"a"}) || !reflect.DeepEqual(actions, []string{"save", "close:a", "close:b"}) {
		t.Fatalf("result=%+v actions=%v err=%v", result, actions, err)
	}
	actions = nil
	if _, err := executeWorkspaceSleep(ports, "C:/repo", []string{"a"}, captures); err == nil || len(actions) != 0 {
		t.Fatalf("stale snapshot should not change anything: %v %v", actions, err)
	}
	ports.save = func(map[string]*sleepingAgentRecord) error { return errors.New("disk full") }
	if _, err := executeWorkspaceSleep(ports, "C:/repo", []string{"a", "b"}, captures); err == nil || len(actions) != 0 {
		t.Fatalf("save failure must not close terminals: %v %v", actions, err)
	}
}

func TestWorkspaceSleepHandlerRejectsInvalidAndStaleRequests(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Server{DB: db, Terminals: terminal.NewManager(nil, nil)}
	for _, body := range []string{`{"cwd":"C:/work","terminals":["gone"],"captures":{}}`, `{"cwd":"C:/work","terminals":[],"captures":{"x":null}}`} {
		w := httptest.NewRecorder()
		s.handleWorkspaceSleep(w, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(body)))
		if w.Code < 400 {
			t.Fatalf("invalid request accepted: %s: %d %s", body, w.Code, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	s.handleWorkspaceSleep(w, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"cwd":"C:/work","terminals":[],"captures":{}}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("empty workspace: %d %s", w.Code, w.Body.String())
	}
}

func TestWorkspaceSleepCancellationMayArriveFirst(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Server{DB: db, Terminals: terminal.NewManager(nil, nil)}
	cancel := httptest.NewRecorder()
	s.handleCancelWorkspaceSleep(cancel, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"operationId":"operation-1"}`)))
	if cancel.Code != http.StatusOK {
		t.Fatalf("cancel: %d %s", cancel.Code, cancel.Body.String())
	}
	w := httptest.NewRecorder()
	s.handleWorkspaceSleep(w, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"operationId":"operation-1","cwd":"C:/work","terminals":[],"captures":{}}`)))
	if w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte("workspace was reopened")) {
		t.Fatalf("sleep: %d %s", w.Code, w.Body.String())
	}
}

func TestWorkspaceSleepStateAndLateCancellation(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Server{DB: db, Terminals: terminal.NewManager(nil, nil)}
	call := func(handler func(http.ResponseWriter, *http.Request), body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(body)))
		return w
	}
	w := call(s.handleWorkspaceSleep, `{"operationId":"op-1","cwd":"C:/work","terminals":[],"captures":{}}`)
	if w.Code != http.StatusOK {
		t.Fatalf("sleep: %d %s", w.Code, w.Body.String())
	}
	get := func() workspaceSleepState {
		raw, _, err := db.GetSetting("workspace_sleep_states")
		if err != nil {
			t.Fatal(err)
		}
		var states map[string]workspaceSleepState
		if err := json.Unmarshal(raw, &states); err != nil {
			t.Fatal(err)
		}
		return states["c:/work"]
	}
	if !get().Sleeping {
		t.Fatal("successful sleep was not recorded")
	}
	w = call(s.handleCancelWorkspaceSleep, `{"operationId":"older","cwd":"C:/work"}`)
	if w.Code != http.StatusOK || !get().Sleeping {
		t.Fatal("unrelated cancellation cleared newer sleep")
	}
	w = call(s.handleCancelWorkspaceSleep, `{"operationId":"op-1","cwd":"C:/work"}`)
	if w.Code != http.StatusOK || get().Sleeping {
		t.Fatal("late cancellation did not wake workspace")
	}
}

func TestWorkspaceWakeWhileSleepIsQueued(t *testing.T) {
	db, err := storage.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Server{DB: db, Terminals: terminal.NewManager(nil, nil)}
	s.workspaceSleepMu.Lock()
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		w := httptest.NewRecorder()
		s.handleWorkspaceSleep(w, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"operationId":"queued","cwd":"/work","terminals":[],"captures":{}}`)))
		result <- w
	}()
	time.Sleep(100 * time.Millisecond)
	wake := httptest.NewRecorder()
	s.handleWorkspaceWake(wake, httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"cwd":"/work"}`)))
	s.workspaceSleepMu.Unlock()
	w := <-result
	if wake.Code != http.StatusOK || w.Code != http.StatusOK || !bytes.Contains(w.Body.Bytes(), []byte("workspace was reopened")) {
		t.Fatalf("wake=%s sleep=%s", wake.Body.String(), w.Body.String())
	}
}

func TestWorkspaceSleepHandlerPersistsAndClosesRealTerminal(t *testing.T) {
	dir := t.TempDir()
	db, err := storage.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	manager := terminal.NewManager(nil, nil)
	defer manager.KillAll()
	sessionID := "saved-session"
	term, err := manager.Create(terminal.CreateRequest{CWD: dir, ResumedSessionID: &sessionID})
	if err != nil {
		t.Fatalf("create terminal: %v", err)
	}
	s := &Server{DB: db, Terminals: manager}
	body, err := json.Marshal(map[string]any{"operationId": "integration", "cwd": dir, "terminals": []string{term.ID}, "captures": map[string]*sleepingAgentRecord{term.ID: {TerminalID: term.ID, CWD: dir, Provider: "codex", SessionID: sessionID}}})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	s.handleWorkspaceSleep(w, httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body)))
	var outcome workspaceSleepResult
	if err := json.Unmarshal(w.Body.Bytes(), &outcome); err != nil || w.Code != http.StatusOK || outcome.Failure != "" || !reflect.DeepEqual(outcome.Closed, []string{term.ID}) {
		t.Fatalf("sleep: status=%d body=%s err=%v", w.Code, w.Body.String(), err)
	}
	if _, err := manager.Get(term.ID); !errors.Is(err, terminal.ErrNotFound) {
		t.Fatalf("terminal remains: %v", err)
	}
	value, found, err := db.GetSetting("sleeping_agents")
	var records map[string]sleepingAgentRecord
	if err != nil || !found || json.Unmarshal(value, &records) != nil || records[term.ID].SessionID != sessionID {
		t.Fatalf("missing recovery record: %s %v", value, err)
	}
}

func TestSleepPathKey(t *testing.T) {
	if sleepPathKey(`C:\Work\`) != sleepPathKey(`c:/work`) {
		t.Fatal("Windows paths differ")
	}
	if sleepPathKey(`/Work`) == sleepPathKey(`/work`) {
		t.Fatal("Unix paths are case sensitive")
	}
	if sleepPathKey(`\\wsl$\Ubuntu\Work`) != sleepPathKey(`//wsl.localhost/Ubuntu/Work`) {
		t.Fatal("WSL aliases differ")
	}
}

func TestWorkspaceSleepStopsWhenTerminalAppearsDuringCapture(t *testing.T) {
	terms := []terminal.Info{{ID: "a", CWD: "/work", Status: "running", NativeSessionID: "native"}}
	closed := false
	ports := workspaceSleepPorts{
		list: func() []terminal.Info { return terms },
		save: func(map[string]*sleepingAgentRecord) error {
			terms = append(terms, terminal.Info{ID: "new", CWD: "/work", Status: "running"})
			return nil
		},
		close: func(string) error { closed = true; return nil },
	}
	result, err := executeWorkspaceSleep(ports, "/work", []string{"a"}, map[string]*sleepingAgentRecord{"a": {TerminalID: "a", CWD: "/work", Provider: "codex", NativeSessionID: "native"}})
	if err != nil || result.Failure == "" || closed {
		t.Fatalf("new terminal must prevent sleep: %+v %v closed=%v", result, err, closed)
	}
}

func TestWorkspaceSleepRejectsMismatchedResumedSession(t *testing.T) {
	session := "actual"
	ports := workspaceSleepPorts{
		list: func() []terminal.Info {
			return []terminal.Info{{ID: "a", CWD: "/work", Status: "running", ResumedSessionID: &session}}
		},
		save: func(map[string]*sleepingAgentRecord) error {
			t.Fatal("mismatched identity must not be saved")
			return nil
		},
		close: func(string) error { t.Fatal("mismatched identity must not be closed"); return nil },
	}
	_, err := executeWorkspaceSleep(ports, "/work", []string{"a"}, map[string]*sleepingAgentRecord{"a": {TerminalID: "a", CWD: "/work", Provider: "codex", SessionID: "different"}})
	if err == nil {
		t.Fatal("mismatched resumed session accepted")
	}
	ports.list = func() []terminal.Info {
		return []terminal.Info{{ID: "a", CWD: "/work", Status: "running", Command: "[CONTEXT HANDOFF", ResumedSessionID: &session}}
	}
	ports.save = func(map[string]*sleepingAgentRecord) error { return nil }
	ports.close = func(string) error { return nil }
	if _, err := executeWorkspaceSleep(ports, "/work", []string{"a"}, map[string]*sleepingAgentRecord{"a": {TerminalID: "a", CWD: "/work", Provider: "codex", SessionID: "new-session"}}); err != nil {
		t.Fatalf("handoff may have a new session: %v", err)
	}
}
